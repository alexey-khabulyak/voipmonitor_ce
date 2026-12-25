import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { codebookData, codebookFits, type CodebookEntry, type CodebookPage, type CodebookKind, type CodebookChange, type CodebookDelete } from '../../shared/nativeCodebooks.ts'
import { codebookRows, type DirectoryImport } from '../../shared/nativeDirectoryImport.ts'
import { canDeleteCodebook, ensureUnused } from './native-codebook-references.ts'
import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import type { Schema } from './db.ts'

type Column = { col:string, actions:string, encoding:string|null, engine:string }
type Source = {id:number,name:string,members:string,note:string|null,side?:number|null,
  server?:number|null,trunk?:number|null,sipHistory?:number|null}

function fail(statusCode:number):never {
  throw createError({statusCode,statusMessage:'Group unavailable'})
}

export function codebookAccess(kind:CodebookKind, columns:Column[], editor:boolean) {
  const values = ['descr',kind,'note']
  const fields = [...values,...(kind==='ip'?['server','trunk','sip_history_group']:kind==='domain'?['side']:[])]
  const has = (field:string, action:string)=>columns.some(c=>c.col===field && c.actions.split(',').includes(action))
  if (!['id',...fields].every(field=>has(field,'select'))) fail(403)
  const encoding = (field:string)=>columns.find(c=>c.col===field)?.encoding
  const writable = editor && columns.every(c=>c.engine==='InnoDB') &&
    values.every(field=>['utf8','utf8mb3','utf8mb4','latin1'].includes(encoding(field)??''))
  const latin1 = values.filter(field=>encoding(field)==='latin1')
    .map(field=>field==='descr'?'name':field===kind?'members':'note')
  return {
    latin1,
    rights:{
      create:writable && fields.every(field=>has(field,'insert')),
      edit:writable && fields.every(field=>has(field,'update')),
    },
  }
}

export function codebookRow(kind:CodebookKind, row:Source):CodebookEntry {
  const common = {name:row.name,members:row.members,note:row.note??''}
  const roles = {server:row.server===1,trunk:row.trunk===1,sipHistory:row.sipHistory===1}
  const side = row.side??0
  const parsed = codebookData.safeParse({kind,...common,...(kind==='ip'?roles:kind==='domain'?{side}:{})})
  const supported = parsed.success && parsed.data.name===row.name && parsed.data.members===row.members &&
    row.name.length<=255 && row.members.length<=1024 &&
    (kind!=='ip' || [row.server,row.trunk,row.sipHistory].every(v=>v===0 || v===1 || v===null))
  return {id:row.id,...common,...roles,side:side===1 || side===2 ? side : 0,supported}
}

async function snapshot(db:Kysely<Schema>, kind:CodebookKind, editor:boolean, lock:boolean):Promise<CodebookPage> {
  const table = 'cb_'+kind+'_groups'
  const columns = await sql<Column>`select c.column_name as col,c.privileges as actions,
      c.character_set_name as encoding,t.engine as engine
    from information_schema.columns c join information_schema.tables t
      on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=database() and c.table_name=${table}`.execute(db)
  const access = codebookAccess(kind,columns.rows,editor)
  const extra = kind==='ip' ? sql`,server,trunk,sip_history_group as sipHistory` : kind==='domain' ? sql`,side` : sql``
  // A bounded preview protects existing long definitions from partial writes.
  const result = await sql<Source>`select id,left(descr,256) as name,left(${sql.ref(kind)},1025) as members,
    left(note,2049) as note ${extra} from ${sql.table(table)}
    order by id limit 501 ${lock?sql`lock in share mode`:sql``}`.execute(db)
  if (result.rows.length>500) fail(413)
  const revision = createHash('sha256').update(JSON.stringify([kind,result.rows])).digest('hex')
  const rows = result.rows.map(row=>codebookRow(kind,row)).sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id)
  const remove=editor && columns.rows.every(c=>c.engine==='InnoDB') && await canDeleteCodebook(db,kind)
  return {...access,kind,revision,rows,rights:{...access.rights,delete:remove}}
}

function fields(data:CodebookChange['data']) {
  const values:Record<string,string|number|null> = {descr:data.name,[data.kind]:data.members,note:data.note||null}
  if (data.kind==='ip') Object.assign(values,{server:+data.server,trunk:+data.trunk,sip_history_group:+data.sipHistory})
  if (data.kind==='domain') values.side=data.side||null
  return values
}

export async function nativeCodebooks(db:Kysely<Schema>, actor:ServerIdentity, kind:CodebookKind, change?:CodebookChange|DirectoryImport|CodebookDelete) {
  const actions=actor.nativeActions
  if (actor.provider!=='voipmonitor' || !unrestrictedAccount(actor) || actor.pending || !actions?.codebooks?.includes(kind) ||
      (change && !actions.codebookEdit)) fail(403)
  if (change && 'data' in change && change.data.kind!==kind) fail(400)
  const updates:Omit<CodebookChange,'revision'>[]=[]
  if (change && !('action' in change)) {
    try {
      if ('csv' in change) updates.push(...codebookRows(kind,change.csv))
      else updates.push(change)
    } catch { fail(400) }
  }
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const before = await snapshot(trx,kind,!!actions.codebookEdit,!!change)
      if (!change) return before
      if ('action' in change && !before.rights.delete) fail(403)
      if (before.revision!==change.revision) fail(409)
      if ('action' in change) {
        if (change.action!=='delete' || !before.rows.some(row=>row.id===change.id && row.supported)) fail(409)
        await ensureUnused(trx,kind,change.id)
        const removed=await sql`delete from ${sql.table('cb_'+kind+'_groups')} where id=${change.id}`.execute(trx)
        if (Number(removed.numAffectedRows)!==1) fail(409)
        const after=await snapshot(trx,kind,true,true)
        if (after.rows.length!==before.rows.length-1 || after.rows.some(row=>row.id===change.id)) fail(409)
        return after
      }
      if (updates.some(({id})=>!before.rights[id?'edit':'create'])) fail(403)
      if (before.rows.length+updates.filter(({id})=>!id).length>500) fail(413)
      const table=sql.table('cb_'+kind+'_groups')
      const expected=new Map<number,CodebookChange['data']>()
      for (const {id,data} of updates) {
        if (id && !before.rows.some(row=>row.id===id && row.supported)) fail(409)
        if (!codebookFits(data,before.latin1)) fail(400)
        const duplicate=await sql`select id from ${table} where descr=${data.name} and id<>${id??0} limit 1 lock in share mode`.execute(trx)
        if (duplicate.rows.length) fail(409)
        const values=fields(data)
        let savedId=id
        if (id) {
          const sets=Object.entries(values).map(([field,value])=>sql`${sql.ref(field)}=${value}`)
          await sql`update ${table} set ${sql.join(sets)} where id=${id}`.execute(trx)
        } else {
          const names=Object.keys(values).map(field=>sql.ref(field))
          const created=await sql`insert into ${table} (${sql.join(names)}) values (${sql.join(Object.values(values))})`.execute(trx)
          savedId=Number(created.insertId)
        }
        if (!savedId || !Number.isSafeInteger(savedId) || savedId<1 || expected.has(savedId)) fail(409)
        expected.set(savedId,data)
      }
      const after=await snapshot(trx,kind,true,true)
      for (const [savedId,data] of expected) {
        const saved=after.rows.find(row=>row.id===savedId)
        if (!saved?.supported || saved.name!==data.name || saved.members!==data.members || saved.note!==data.note ||
            (data.kind==='domain' && data.side!==saved.side) ||
            (data.kind==='ip' && (data.server!==saved.server || data.trunk!==saved.trunk || data.sipHistory!==saved.sipHistory))) fail(409)
      }
      return after
    })
  } catch (error) {
    if (isError(error)) throw error
    if ((error as {code?:string}).code==='ER_ROW_IS_REFERENCED_2') fail(422)
    if (['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT','ER_DUP_ENTRY'].includes((error as {code?:string}).code??'')) fail(409)
    fail(503)
  }
}
