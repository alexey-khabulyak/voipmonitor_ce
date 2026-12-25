import { sql, type Kysely } from 'kysely'
import { createError } from 'h3'
import { nativeAuditSize, type NativeAuditCall, type NativeAuditCalls, type NativeAuditFilter, type NativeAuditPage } from '../../shared/nativeAudit.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import { replayNativeFilter } from './native-audit-replay.ts'
import { nativeAdministrator } from './native-access.ts'

type RecordRow={linked?:number,id:number,at:string|null,user_name:string|null,activity:number|null,reason:string|null}
const utc=(n:number)=>new Date(n).toISOString().slice(0,23).replace('T',' ')

export function nativeAuditWhere(filter:NativeAuditFilter,before:number) {
  const conditions=[sql`id <= ${before}`]
  if(filter.from!=null) conditions.push(sql`at >= ${utc(filter.from)}`)
  if(filter.to!=null) conditions.push(sql`at < ${utc(filter.to)}`)
  if(filter.search) conditions.push(sql`(locate(${filter.search},user_name)>0 or locate(${filter.search},reason)>0)`)
  return sql.join(conditions,sql` and `)
}

function linksFor(actor:ServerIdentity) {
  if(!nativeAdministrator(actor) || !actor.grants.includes('audit') ||
    !actor.grants.includes('calls') || !actor.grants.includes('details')) return
  return actor.nativeAuditLinks
}

function linkedColumn(actor:ServerIdentity) {
  const links=linksFor(actor)
  const tests=[]
  if(links?.single) tests.push(sql`audit_log.cdr_id > 0`)
  if(links?.batch) tests.push(sql`exists(select 1 from audit_log_relation_cdr r where r.audit_log_id=audit_log.id and r.cdr_id > 0)`)
  if(links?.filter) tests.push(sql`(activity=11 and uid > 0 and octet_length(filter_data)>0)`)
  return tests.length ? sql`, (${sql.join(tests,sql` or `)}) as linked` : sql` `
}

export async function nativeAuditCalls(db:Kysely<Schema>,actor:ServerIdentity,id:number,page:number,zone='UTC'):Promise<NativeAuditCalls> {
  const links=linksFor(actor)
  if(!links || (!links.single && !links.batch && !links.filter)) throw createError({statusCode:403})
  if(!links.filter) return explicitCalls(db,links,id,page)
  // Resolve the author, memberships and CDR in the same consistent snapshot.
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const direct=links.single ? sql`and coalesce(a.cdr_id,0)=0` : sql``
    const batch=links.batch ? sql`and not exists(select 1 from audit_log_relation_cdr r
      where r.audit_log_id=a.id and r.cdr_id>0)` : sql``
    const result=await sql<{uid:number|null,filter_data:string}>`select a.uid,a.filter_data from audit_log a
      where a.id=${id} and a.activity=11 and octet_length(a.filter_data)>0 ${direct} ${batch}`.execute(trx)
    const event=result.rows[0]
    if(event) return replayNativeFilter(trx,event,page,zone)
    return explicitCalls(trx,links,id,page)
  })
}

async function explicitCalls(db:Kysely<Schema>,links:NonNullable<ServerIdentity['nativeAuditLinks']>,
  id:number,page:number):Promise<NativeAuditCalls> {
  const sources=[]
  if(links?.single) sources.push(sql`select cdr_id from audit_log where id=${id} and cdr_id > 0`)
  if(links?.batch) sources.push(sql`select distinct r.cdr_id from audit_log_relation_cdr r
    join audit_log a on a.id=r.audit_log_id where r.audit_log_id=${id} and r.cdr_id > 0`)
  if(!sources.length) throw createError({statusCode:403})
  // Collapse duplicate references. Keep every distinct CDR date for a reused ID.
  const result=await sql<NativeAuditCall>`select c.ID,c.calldate,c.caller,c.called from (${sql.join(sources,sql` union `)}) linked
    join cdr c on c.ID=linked.cdr_id
    order by c.calldate desc,c.ID desc limit ${nativeAuditSize+1} offset ${(page-1)*nativeAuditSize}`.execute(db)
  return {rows:result.rows.slice(0,nativeAuditSize),more:result.rows.length>nativeAuditSize}
}

export async function nativeAuditPage(db:Kysely<Schema>,actor:ServerIdentity,filter:NativeAuditFilter):Promise<NativeAuditPage> {
  if(!nativeAdministrator(actor) || !actor.grants.includes('audit')) throw createError({statusCode:403})
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const before=filter.before ?? Number((await sql<{id:number|null}>`select max(id) as id from audit_log`.execute(trx)).rows[0]?.id ?? 0)
    const where=nativeAuditWhere(filter,before)
    const count=await sql<{n:string}>`select count(*) as n from audit_log where ${where}`.execute(trx)
    const total=Number(count.rows[0]!.n)
    const page=Math.min(filter.page,Math.max(1,Math.ceil(total/nativeAuditSize)))
    // Do not load filter_data, credentials or other GUI state into the browser.
    const result=await sql<RecordRow>`select id,at,user_name,activity,reason${linkedColumn(actor)} from audit_log where ${where}
      order by at desc,id desc limit ${nativeAuditSize} offset ${(page-1)*nativeAuditSize}`.execute(trx)
    const rows=result.rows.map(row=>{
      const time=row.at ? Date.parse(row.at.replace(' ','T')+'Z') : NaN
      return {id:row.id,at:Number.isFinite(time)?time:null,username:row.user_name,activity:row.activity,reason:row.reason,
        ...(Number(row.linked)===1 ? {linked:true} : {})}
    })
    return {rows,total,page,before}
  })
}
