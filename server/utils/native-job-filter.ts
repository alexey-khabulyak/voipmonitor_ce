import { isIPv4 } from 'node:net'
import { sql,type Kysely,type RawBuilder } from 'kysely'
import { auditCriteria,criterionSql } from './native-audit-replay.ts'
import { addressRange } from './visibility.ts'
import type { Schema } from './db.ts'

export const jobFilterColumns=['ip','number','cb_ip_groups_id','cb_number_groups_id','config_filter_cdr'] as const
export type JobFilter={ip?:unknown,number?:unknown,cb_ip_groups_id?:unknown,cb_number_groups_id?:unknown,config_filter_cdr?:unknown}
type Kind='ip'|'number'
type Groups=Record<Kind,Map<number,string>>
const kinds=['ip','number'] as const
const ref=(row:JobFilter,kind:Kind)=>kind==='ip'?row.cb_ip_groups_id:row.cb_number_groups_id

// Fetch only groups referenced by accessible jobs. Do not expose their members in the list.
export async function jobGroups(db:Kysely<Schema>,rows:JobFilter[]) {
  const groups:Groups={ip:new Map(),number:new Map()}
  for(const kind of kinds) {
    const ids=[...new Set(rows.map(r=>ref(r,kind)).filter((v):v is number=>typeof v==='number' && v>0))]
    if(!ids.length) continue
    const result=await sql<{id:number,members:string}>`select id,${sql.ref(kind)} members
      from ${sql.table('cb_'+kind+'_groups')} where id in (${sql.join(ids)})
      ${kind==='ip'?sql`and coalesce(server,0)=0 and coalesce(trunk,0)=0`:sql``}`.execute(db).catch((error:unknown)=>{
      if(['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','ER_TABLEACCESS_DENIED_ERROR','ER_COLUMNACCESS_DENIED_ERROR']
        .includes((error as {code?:string}).code??'')) return {rows:[]}
      throw error
    })
    for(const row of result.rows) groups[kind].set(row.id,row.members)
  }
  return groups
}

function members(value:unknown,kind:Kind,group=false) {
  if(typeof value!=='string'||value.length>16384) return null
  const list=value.trim().split(/,|\r?\n/).map(x=>x.trim())
  if(list.length>256) return null
  const conditions:RawBuilder<unknown>[]=[]
  for(const item of list) {
    if(kind==='ip') {
      if(!/^([0-9.]+)(\/(?:[0-9]|[12]\d|3[0-2]))?$/.test(item)||!isIPv4(item.split('/')[0]!)) return null
      const [a,b]=addressRange(item)
      conditions.push(sql`(c.sipcallerip between ${a} and ${b} or c.sipcalledip between ${a} and ${b})`)
    } else {
      if(!/^\+?[0-9*#-]{1,40}%?$/.test(item)||!/[0-9]/.test(item)) return null
      const pattern=group&&!item.endsWith('%')?item+'%':item
      conditions.push(sql`(c.caller like ${pattern} or c.called like ${pattern})`)
    }
  }
  return conditions
}

// NULL means the saved selection cannot be reproduced. Never discard an
// unknown predicate, an empty/missing group or an invalid list item.
export function jobFilter(row:JobFilter,groups:Groups,mode:'alert'|'report') {
  const parts:RawBuilder<unknown>[]=[]
  const version:unknown[]=[]
  for(const kind of kinds) {
    const raw=row[kind],id=ref(row,kind)
    const values:RawBuilder<unknown>[]=[]
    if(raw!=null && raw!=='') {
      const direct=members(raw,kind)
      if(!direct) return null
      values.push(...direct)
      version.push([kind,raw])
    }
    if(id!=null && id!==0) {
      if(typeof id!=='number'||!Number.isSafeInteger(id)||id<1) return null
      const saved=groups[kind].get(id)
      const group=members(saved,kind,true)
      if(!group) return null
      values.push(...group)
      version.push([kind,id,saved])
    }
    if(values.length) parts.push(sql`(${sql.join(values,sql` or `)})`)
  }
  const raw=row.config_filter_cdr
  if(raw!=null && typeof raw!=='string') return null
  const filter=raw?.trim()
  const conditions:RawBuilder<unknown>[]=[]
  if(parts.length) conditions.push(sql`(${sql.join(parts,mode==='alert'?sql` or `:sql` and `)})`)
  if(filter && filter!=='{}' && filter!=='[]') {
    const criteria=auditCriteria(filter)
    if(!criteria?.length || criteria.some(c=>c.field==='from'||c.field==='to')) return null
    conditions.push(...criteria.map(criterionSql))
    version.push(filter)
  }
  return {version,where:conditions.length ? sql`(${sql.join(conditions,sql` and `)})` : sql`1=1`}
}
