import { deletePrivilege } from './native-privileges.ts'
import { sql, type Kysely } from 'kysely'
import { createError } from 'h3'
import { markerFragments, type CallKey } from '../../shared/cdrLinks.ts'
import type { Schema } from './db.ts'
import type { NoteChange } from './cdr-notes.ts'
import { attachmentBytes,type AttachmentRow } from './native-attachment.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'

type Column = { name:string, rightsList:string }
type Rights = { create:boolean, edit:boolean, remove:boolean, attach?:boolean, author?:boolean }
export const readOnlyNotes: Rights = { create:false, edit:false, remove:false }
const attachmentFields = ['attachment_name','attachment_type','attachment_size','attachment_content','attachment_th_size','attachment_th_content']
const required = ['id','cdr_id','note','created_at','changed_at', 'created_user_name','changed_user_name',...attachmentFields]

export function notePermissions(columns:Column[], canDelete:boolean): Rights | null {
  if (!columns.length) return null
  const allowed = (keys:string[], right:string) => keys.every(key =>
    columns.some(col => col.name === key && col.rightsList.toLowerCase().split(',').includes(right)))
  if (!allowed(required,'select')) throw createError({ statusCode:503, statusMessage:'Incomplete CDR note access' })
  return {
    create:allowed(['cdr_id','note','created_at','created_user_name'],'insert'),
    edit:allowed(['note','changed_uid','changed_user_name','changed_at'],'update'),
    remove:canDelete,
  }
}

async function nativeAccess(db:Kysely<Schema>) {
  const columns = await sql<Column>`select column_name as name, privileges as rightsList
    from information_schema.columns where table_schema=database() and table_name='cdr_note'`.execute(db)
  if (!columns.rows.length) return null
  // COLUMNS.PRIVILEGES does not include DELETE. Check direct grants for the current account only.
  const grants = await sql<{ permitted:number }>`select ${deletePrivilege('cdr_note')} as permitted`.execute(db)
  const rights=notePermissions(columns.rows,Boolean(Number(grants.rows[0]?.permitted)))
  const inserts=columns.rows.filter(c=>c.rightsList.toLowerCase().split(',').includes('insert')).map(c=>c.name)
  if(rights?.create) {
    rights.author=inserts.includes('created_uid')
    rights.attach=attachmentFields.slice(0,4).every(key=>inserts.includes(key))
  }
  return rights
}

const sources = new WeakMap<Kysely<Schema>, Promise<Rights|null>>()
export function nativeNoteAccess(db:Kysely<Schema>) {
  const previous = sources.get(db)
  if (previous) return previous
  const result = nativeAccess(db).finally(() => { sources.delete(db) })
  sources.set(db,result)
  return result
}

// The official key omits calldate. Count all occurrences, including CDR outside
// the current account's visibility, before attaching a note to a visible row.
export function nativeMarkerQuery(rows:CallKey[]) {
  const keys = [...new Set(rows.map(row => row.ID))].map(id => sql`cast(${id} as unsigned)`)
  return sql<CallKey>`select c.ID, min(c.calldate) as calldate from cdr c
    where c.ID in (${sql.join(keys)}) and c.ID in (select n.cdr_id from cdr_note n where n.cdr_id in (${sql.join(keys)}))
    group by c.ID having count(*)=1`
}
export async function nativeNoteMarkers(db:Kysely<Schema>, rows:CallKey[]) {
  if (!rows.length) return []
  return markerFragments(rows,(await nativeMarkerQuery(rows).execute(db)).rows)
}

const attachment = sql`(attachment_content is not null or attachment_th_content is not null
  or coalesce(attachment_name,'')<>'' or coalesce(attachment_type,'')<>''
  or coalesce(attachment_size,0)<>0 or coalesce(attachment_th_size,0)<>0)`
// Native timestamps have only second precision. Include text and attribution
// so concurrent edits in the same second cannot overwrite one another.
const revision = sql`sha2(json_array(id,cdr_id,note,created_at,created_user_name,changed_at,changed_user_name),256)`
type NativeRow = { id:string, revision:string, body:string, updated_at:string|null, created_at:string|null,
  attachment:number, edited:number, file:string|null }

export async function noteAttachment(db:Kysely<Schema>,key:CallKey,note:number,scopes?:Visibility[]) {
  if(!await nativeNoteAccess(db)) return
  const result=await sql<AttachmentRow>`select n.attachment_name name,n.attachment_size size,n.attachment_content content
    from cdr_note n join cdr c on c.ID=n.cdr_id
    where n.id=${note} and c.ID=cast(${key.ID} as unsigned) and c.calldate=${key.calldate}
      and (select count(*) from cdr where ID=cast(${key.ID} as unsigned))=1
      and ${visibilityCondition(scopes,'c')}`.execute(db)
  return result.rows[0]
}

export async function nativeLegNotes(db:Kysely<Schema>, key:CallKey, actor:string, change?:NoteChange,uid?:number) {
  const id = sql`cast(${key.ID} as unsigned)`
  const unique = sql`(select count(*)=1 and min(calldate)=cast(${key.calldate} as datetime(6)) from cdr where ID=${id})`
  if (change) {
    if (change.action!=='create' && typeof change.revision!=='string') throw createError({statusCode:409})
    const file=change.action==='create' ? change.file : undefined
    const bytes=file && attachmentBytes(file)
    const write = change.action==='create'
      ? sql`insert into cdr_note (cdr_id,note,created_at,created_user_name${uid ? sql`,created_uid` : sql``}
          ${file ? sql`,attachment_name,attachment_type,attachment_size,attachment_content` : sql``})
          select ${id},${change.body},utc_timestamp(),${actor}${uid ? sql`,${uid}` : sql``}
          ${file && bytes ? sql`,${file.name},'application/octet-stream',${bytes.length},${bytes}` : sql``} where ${unique}`
      : sql`${change.action==='delete' ? sql`delete from cdr_note`
        : sql`update cdr_note set note=${change.body},changed_at=utc_timestamp(),changed_user_name=${actor},changed_uid=${uid??null}`}
        where id=cast(${change.id} as unsigned) and cdr_id=${id} and not ${attachment}
          and ${revision}=${change.revision} and ${unique}`
    const result = await write.execute(db).catch(()=>{
      // MySQL errors may include the query and binary attachment.
      throw createError({statusCode:503,statusMessage:'CDR note write unavailable'})
    })
    if (result.numAffectedRows!==BigInt(1)) throw createError({statusCode:409,statusMessage:'CDR note conflict'})
  }
  const checked = await sql<{ valid:number }>`select ${unique} as valid`.execute(db)
  if (!Number(checked.rows[0]?.valid)) throw createError({statusCode:409,statusMessage:'Ambiguous CDR key'})
  const result = await sql<NativeRow>`select cast(id as char) as id,coalesce(note,'') as body,
    created_at,coalesce(changed_at,created_at) as updated_at,changed_at is not null as edited,
    ${attachment} as attachment,${revision} as revision,
    if(attachment_size=octet_length(attachment_content),attachment_name,null) as file
    from cdr_note where cdr_id=${id} and ${unique} order by cdr_note.id desc`.execute(db)
  return result.rows.map(row => ({ ...row, attachment:!!Number(row.attachment), edited:!!Number(row.edited) }))
}
