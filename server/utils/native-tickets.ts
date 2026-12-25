import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { sql,type Kysely } from 'kysely'
import { markerFragments,type CallKey } from '../../shared/cdrLinks.ts'
import type { NativeTicketChange,TicketSearch,TrackerDetail,TrackerFields,TrackerOption,TrackerPage,TrackerRow } from '../../shared/nativeTickets.ts'
import type { Schema } from './db.ts'
import { attachmentBytes,type AttachmentRow } from './native-attachment.ts'
import { unrestrictedAccount,type ServerIdentity } from './unrestricted.ts'

type Db=Kysely<Schema>
type Policy={id:number,name:string,preferred:number,write:boolean,comment:boolean}
const missing=()=>createError({statusCode:404,statusMessage:'Ticket not found'})
const denied=()=>createError({statusCode:403,statusMessage:'Ticket unavailable'})
const conflict=()=>createError({statusCode:409,statusMessage:'Reload ticket'})
function principal(actor:ServerIdentity) {
  const me=Number(actor.id.slice(4))
  if(!Number.isSafeInteger(me)||me<1||actor.provider!=='voipmonitor'||!unrestrictedAccount(actor)||
    !actor.grants.includes('tickets')||!actor.grants.includes('details')||!actor.grants.includes('calls')) throw denied()
  return {me,admin:actor.grants.includes('users') && actor.grants.includes('groups')}
}

// A category with explicit assignments is never treated as unrestricted.
async function categories(db:Db,actor:ServerIdentity):Promise<Policy[]> {
  const {me,admin}=principal(actor)
  const {rows}=await sql<TrackerOption & {preferred:number,total:number,own:number,edits:number,comments:number}>`
    select c.id,c.category name,c.default_select preferred,count(a.id) total,
      count(if(a.user_uid=${me},1,null)) own,
      sum(if(a.user_uid=${me} and a.auth_write_ticket=1,1,0)) edits,
      sum(if(a.user_uid=${me} and a.auth_new_comment=1,1,0)) comments
    from tracker_category c left join tracker_category_user a on a.category_id=c.id
    group by c.id,c.category,c.default_select order by c.category`.execute(db)
  return rows.flatMap(r=>{
    const all=admin || Number(r.total)===0
    if(!all && Number(r.own)!==1) return []
    return [{id:r.id,name:r.name,preferred:r.preferred,write:all||Number(r.edits)===1,comment:all||Number(r.comments)===1}]
  })
}
const access=(cats:Policy[])=>cats.length ? sql`t.category_id in (${sql.join(cats.map(c=>c.id))})` : sql`false`
export function ticketAttachment(db:Db,actor:ServerIdentity,ticket:number,comment:number) {
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const cats=await categories(trx,actor)
    const result=await sql<AttachmentRow>`select c.attachment_name name,c.attachment_size size,c.attachment_content content
      from tracker_ticket_comment c join tracker_ticket t on t.id=c.ticket_id
      where t.id=${ticket} and c.id=${comment} and ${access(cats)}`.execute(trx)
    return result.rows[0]
  })
}
const columns=sql`t.id,t.title,t.category_id category,t.assigned_uid assigned,t.status_id status,t.priority,t.deadline,
  t.created_user_name creator,coalesce(t.changed_at,t.created_at) updated,coalesce(nullif(u.name,''),u.username) assignee`
const tables=sql`tracker_ticket t left join users u on u.id=t.assigned_uid`
async function options(db:Db,actor:ServerIdentity) {
  const {me}=principal(actor)
  const cats=await categories(db,actor)
  const statuses=(await sql<TrackerOption>`select id,status name,default_select preferred from tracker_status order by id`.execute(db)).rows
  const priorities=(await sql<TrackerOption>`select distinct priority id,cast(priority as char) name,default_select preferred
    from tracker_priority where priority is not null order by priority`.execute(db)).rows
  const agents=(await sql<TrackerOption>`select u.id,u.username name from users u
    left join ${sql.table('groups')} g on g.id=u.id_group where coalesce(u.blocked,0)=0
    and ${profileAllows('can_tracker')}
    and ${profileAllows('can_cdr')} order by name,u.id`.execute(db)).rows
  return {me,categories:cats,statuses,priorities,agents}
}

// The native relation has no calldate. Never guess which partition a reused ID belongs to.
async function uniqueCall(db:Db,key:CallKey) {
  const rows=(await sql<CallKey>`select ID,calldate from cdr where ID=cast(${key.ID} as unsigned) limit 2`.execute(db)).rows
  if(rows.length!==1 || rows[0]?.calldate!==key.calldate) throw missing()
}

export async function nativeTicketKeys(db:Db,actor:ServerIdentity,rows:CallKey[]) {
  if(!rows.length) return []
  try {
    const cats=await categories(db,actor)
    if(!cats.length) return []
    const ids=sql.join(rows.map(r=>sql`cast(${r.ID} as unsigned)`))
    const {rows:keys}=await sql<CallKey>`select c.ID,min(c.calldate) calldate from cdr c
      where c.ID in (${ids}) and exists(select 1 from tracker_ticket_relation_cdr l
        join tracker_ticket t on t.id=l.ticket_id where l.cdr_id=c.ID and ${access(cats)})
      group by c.ID having count(*)=1`.execute(db)
    return markerFragments(rows,keys)
  } catch { return [] }
}

type Item=TrackerRow & {description:string,authorId:number}
async function detail(db:Db,actor:ServerIdentity,id:number,cats:Policy[]):Promise<TrackerDetail> {
  const {me,admin}=principal(actor)
  const [row]=(await sql<Item>`select ${columns},t.description,t.created_uid authorId from ${tables}
    where t.id=${id} and ${access(cats)}`.execute(db)).rows
  const cat=cats.find(c=>c.id===row?.category)
  if(!row||!cat) throw missing()
  const columnsAccess=await sql<{name:string,writable:number}>`select column_name name,find_in_set('insert',privileges) writable
    from information_schema.columns where table_schema=database() and find_in_set('select',privileges)
    and ((table_name='tracker_ticket_comment' and column_name in ('attachment_size','attachment_content','attachment_name','attachment_type'))
      or (table_name='tracker_category_user' and column_name='auth_new_attachment'))`.execute(db)
  const files=columnsAccess.rows.filter(c=>c.name!=='auth_new_attachment')
  const canDownload=files.some(c=>c.name==='attachment_size') && files.some(c=>c.name==='attachment_content')
  let canAttach=cat.comment && files.length===4 && files.every(c=>Number(c.writable)>0)
  if(canAttach && !admin) {
    canAttach=columnsAccess.rows.length===5 && !!(await sql`select 1 where not exists(
      select 1 from tracker_category_user where category_id=${cat.id})
      or exists(select 1 from tracker_category_user where category_id=${cat.id}
        and user_uid=${me} and auth_new_attachment=1)`.execute(db)).rows.length
  }
  const comments=(await sql<TrackerDetail['comments'][number]>`select id,created_user_name author,created_at as ${sql.ref('at')},
    title,description body,${canDownload ? sql`if(attachment_size=octet_length(attachment_content),attachment_name,null)` : sql`attachment_name`} file
    from tracker_ticket_comment where ticket_id=${id} order by id desc limit 200`.execute(db)).rows
  const changes=(await sql<TrackerDetail['changes'][number]>`select id,changed_user_name author,changed_at as ${sql.ref('at')},
    field,old_value as ${sql.ref('before')},new_value as ${sql.ref('after')} from tracker_change_log
    where ticket_id=${id} order by id desc limit 200`.execute(db)).rows
  const calls=(await sql<CallKey>`select c.ID,min(c.calldate) calldate from cdr c join
    (select distinct cdr_id from tracker_ticket_relation_cdr where ticket_id=${id}) r on c.ID=r.cdr_id
    group by c.ID having count(*)=1 order by calldate desc limit 200`.execute(db)).rows
  const version=createHash('sha256').update(JSON.stringify([row,comments,calls,changes])).digest('hex')
  return {...row,description:row.description||'',version,comments,calls,changes,canDownload,canAttach,
    canEdit:cat.write && (admin||row.authorId===me||row.assigned===me),canComment:cat.comment}
}

export async function nativeTickets(db:Db,actor:ServerIdentity,q:TicketSearch):Promise<TrackerPage> {
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const opts=await options(trx,actor)
    const conditions=[access(opts.categories)]
    if(q.cdr && q.date) {
      await uniqueCall(trx,{ID:q.cdr,calldate:q.date})
      conditions.push(sql`exists(select 1 from tracker_ticket_relation_cdr l where l.ticket_id=t.id and l.cdr_id=cast(${q.cdr} as unsigned))`)
    }
    if(q.status==='open') conditions.push(sql`exists(select 1 from tracker_status s where s.id=t.status_id and s.status_type=1)`)
    else if(q.status!=='all') conditions.push(sql`t.status_id=${q.status}`)
    if(q.category) conditions.push(sql`t.category_id=${q.category}`)
    if(q.assigned) conditions.push(sql`t.assigned_uid=${q.assigned}`)
    if(q.q) conditions.push(sql`(locate(${q.q},t.title)>0 or locate(${q.q},t.description)>0 or cast(t.id as char)=${q.q})`)
    const where=sql.join(conditions,sql` and `)
    const total=Number((await sql<{n:string}>`select count(*) n from tracker_ticket t where ${where}`.execute(trx)).rows[0]?.n)
    const rows=(await sql<TrackerRow>`select ${columns} from ${tables} where ${where} order by updated desc,t.id desc
      limit 30 offset ${(q.page-1)*30}`.execute(trx)).rows
    const item=q.id ? await detail(trx,actor,q.id,opts.categories) : undefined
    return {...opts,total,rows,item}
  })
}

const names={title:'title',description:'description',status:'status_id',category:'category_id',priority:'priority',assigned:'assigned_uid',deadline:'deadline'} as const
const keys=Object.keys(names) as (keyof TrackerFields)[]

export async function writeNativeTicket(db:Db,actor:ServerIdentity,change:NativeTicketChange) {
  const {me}=principal(actor)
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    // Take the parent lock before reading its current fields and the related history.
    if(change.action!=='create') {
      const locked=await sql`select id from tracker_ticket where id=${change.id} for update`.execute(trx)
      if(!locked.rows.length) throw missing()
    }
    const opts=await options(trx,actor)
    const previous=change.action==='create' ? null : await detail(trx,actor,change.id,opts.categories)
    if(previous && change.action!=='create') {
      if(change.action==='comment' ? !previous.canComment : !previous.canEdit) throw denied()
      if(previous.version!==change.version) throw conflict()
    }
    const created=sql`created_uid=${me},created_user_name=${actor.name},created_at=utc_timestamp()`
    let id=change.action==='create' ? 0 : change.id
    if(change.action==='create'||change.action==='edit') {
      const f=change.fields
      if(!opts.categories.some(c=>c.id===f.category && c.write)) throw denied()
      if(!opts.statuses.some(o=>o.id===f.status)||!opts.priorities.some(o=>o.id===f.priority)||
        (f.assigned!==null && !opts.agents.some(o=>o.id===f.assigned))) throw conflict()
      if(f.assigned!==null && (f.assigned!==previous?.assigned || f.category!==previous?.category)) {
        const [agent]=(await sql`select id from users u where u.id=${f.assigned} and (
           not exists(select 1 from tracker_category_user where category_id=${f.category}) or
           exists(select 1 from tracker_category_user where category_id=${f.category} and user_uid=u.id)
           or (${effectiveAdmin}))`.execute(trx)).rows
        if(!agent) throw denied()
      }
      const changed=keys.filter(k=>!previous || f[k]!==previous[k])
      if(!changed.length) return id
      const values=sql.join(changed.map(k=>sql`${sql.ref(names[k])}=${f[k]}`))
      if(!previous) {
        id=Number((await sql`insert into tracker_ticket set ${values},${created}`.execute(trx)).insertId)
        if(!Number.isSafeInteger(id)||id<1) throw conflict()
      } else {
        await sql`update tracker_ticket set ${values},changed_uid=${me},changed_user_name=${actor.name},changed_at=utc_timestamp() where id=${id}`.execute(trx)
        const display=(k:keyof TrackerFields,fields:TrackerFields)=>{
          if(k==='status') return opts.statuses.find(o=>o.id===fields.status)?.name??fields.status
          if(k==='category') return opts.categories.find(o=>o.id===fields.category)?.name??fields.category
          if(k==='assigned') return opts.agents.find(o=>o.id===fields.assigned)?.name??fields.assigned
          return fields[k]
        }
        for(const k of changed) await sql`insert into tracker_change_log(ticket_id,changed_uid,changed_user_name,changed_at,field,old_value,new_value)
          values(${id},${me},${actor.name},utc_timestamp(),${k},${display(k,previous)},${display(k,f)})`.execute(trx)
      }
    }
    if(change.action==='comment') {
      const file=change.file
      if(file && !previous?.canAttach) throw denied()
      const bytes=file && attachmentBytes(file)
      await sql`insert into tracker_ticket_comment set ticket_id=${id},description=${change.body},${created}
        ${file && bytes ? sql`,attachment_name=${file.name},attachment_type='application/octet-stream',
          attachment_size=${bytes.length},attachment_content=${bytes}` : sql``}`.execute(trx)
    }
    if((change.action==='create'||change.action==='link') && change.call) {
      await uniqueCall(trx,change.call)
      const cdr=sql`cast(${change.call.ID} as unsigned)`
      const links=await sql`select id from tracker_ticket_relation_cdr where ticket_id=${id} and cdr_id=${cdr} limit 1`.execute(trx)
      if(links.rows.length) throw conflict()
      await sql`insert into tracker_ticket_relation_cdr set ticket_id=${id},cdr_id=${cdr},${created}`.execute(trx)
    }
    return id
  })
}
