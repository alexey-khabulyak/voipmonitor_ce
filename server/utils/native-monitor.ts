import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'

const tables={reports:'daily_reports',alerts:'alerts'} as const
type Source=keyof typeof tables
type ScheduleRow={id:number,descr:string|null,disable:number|null,last_run_at:string|null,every_min:number|null,
  at_or_every?:string|null,at_hour?:number|null,at_min?:number|null,timezone?:string|null}

function timestamp(value:string|null) {
  const ms=value ? Date.parse(value.replace(' ','T')+'Z') : NaN
  return Number.isFinite(ms) ? ms : null
}

// Project the configured schedule only. A last_run_at is not proof of delivery.
export function nativeJob(kind:Source,row:ScheduleRow) {
  const at=kind==='reports' && (!row.at_or_every || row.at_or_every==='at')
  const clock=at && row.at_hour!=null && row.at_min!=null
    ? [row.at_hour,row.at_min].map(n=>String(n).padStart(2,'0')).join(':')+' '+(row.timezone || 'UTC') : null
  return {kind,id:kind+'-'+row.id,name:row.descr||'#'+row.id,enabled:!row.disable,
    last:timestamp(row.last_run_at),next:null,result:null,active:false,
    native:true as const,clock,minutes:at ? null : row.every_min}
}

export async function nativeJobs(db:Kysely<Schema>,source:Source) {
  const {rows}=await sql<ScheduleRow>`select id,descr,disable,last_run_at,every_min
    ${source==='reports' ? sql`,at_or_every,at_hour,at_min,timezone` : sql``}
    from ${sql.table(tables[source])} order by id limit 10001`.execute(db)
  if(rows.length>10000) throw Error('Too many schedules')
  return {updated:Date.now(),rows:rows.map(row=>nativeJob(source,row))}
}

// MySQL allocation includes free space inside pages. Avoid fetching any mail content.
export async function nativeHistorySize(db:Kysely<Schema>,source:Source) {
  const table=tables[source]+'_sended'
  const [row]=(await sql<{entries:number,oldest:string|null,newest:string|null,idx:number,total:number}>`
    select h.*,t.index_length idx,t.data_length+t.index_length total from information_schema.tables t
    cross join (select count(*) entries,min(send_time) oldest,max(send_time) newest from ${sql.table(table)}) h
    where t.table_schema=database() and t.table_name=${table}`.execute(db)).rows
  if(!row || row.total==null) throw Error('No table statistics')
  return {source,updated:Date.now(),entries:Number(row.entries),limit:null,results:null,
    oldest:timestamp(row.oldest),newest:timestamp(row.newest),indexBytes:Number(row.idx),totalBytes:Number(row.total)}
}
