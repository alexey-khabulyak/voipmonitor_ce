import { sql, type Kysely, type RawBuilder } from 'kysely'
import { z } from 'zod'
import { nativeAuditSize, type NativeAuditCall, type NativeAuditCalls, type NativeAuditCriterion } from '../../shared/nativeAudit.ts'
import { validCallDate } from '../../shared/callDate.ts'
import { nativeCdrStart } from '../../shared/nativeCdrPeriod.ts'
import { configuredCdrPeriod } from './native-cdr-period.ts'
import type { Schema } from './db.ts'
import { readAuthorScopes } from './native-auth.ts'
import { ipNumber } from './rtp-query.ts'
import { visibilityCondition } from './visibility.ts'

// RecFilter.Form stores combo values as numbers or decimal strings. Do not
// coerce nulls, booleans, arrays, patterns or unknown fields into a search.
const integer=(min:number,max:number)=>z.union([z.int(),z.string().regex(/^(0|[1-9]\d{0,4})$/).transform(Number)])
  .pipe(z.int().min(min).max(max)).optional()
const number=z.string().max(255).regex(/^\+?\d+$/).optional()
const ip=z.ipv4().optional()
const side=integer(0,1)
const port=integer(1,65535)
const timestamp=z.string().length(19).refine(validCallDate)
// Text fields of the filter form are stored as strings, its combo boxes as numbers.
const seconds=z.union([z.number().min(0).max(9999999),z.string().regex(/^\d{1,7}(\.\d{1,3})?$/)]).transform(String).optional()
// A comma list. The stock GUI compares each item with LIKE, without regard to case.
const domains=z.string().max(1024).refine(value=>{
  const items=value.split(',').map(item=>item.trim())
  return items.length<=64 && items.every(item=>/^[a-zA-Z0-9.%_-]{1,255}$/.test(item) && /[^%_]/.test(item))
}).optional()
const sensors=z.union([z.int().min(0).max(65535).transform(String),z.string().regex(/^\d{1,5}(,\d{1,5}){0,63}$/)])
  .refine(value=>value.split(',').every(id=>Number(id)<=65535)).optional()
const filter=z.strictObject({
  fdatefrom:z.string().transform(s=>s.length===10 ? s+' 00:00:00' : s).pipe(timestamp).optional(),
  fdateto:timestamp.optional(),
  frec_filter_sections:z.string().max(2048).optional(),
  fcaller:number, fcalled:number, fcallerd_type:side, fcallerd_search_type:integer(0,3),
  fsipcallerip:ip, fsipcalledip:ip, fsipcallerdip_type:side,
  fsipcallerport:port, fsipcalledport:port, fsipcallerdport_type:side,
  fsipresponse:integer(100,699),
  fcaller_domain:domains, fcalled_domain:domains, fcallerd_domain_type:side,
  fdurationgt:seconds, fdurationlt:seconds, fconnect_durationgt:seconds, fconnect_durationlt:seconds,
  fpddgt:seconds, fpddlt:seconds, fringinggt:seconds, fringinglt:seconds,
  fsensor_id:sensors, fwho_hangup:integer(1,2),
})

export function auditCriteria(raw:string):NativeAuditCriterion[]|null {
  if(typeof raw!=='string' || raw.length>8192) return null
  let value:unknown
  try { value=JSON.parse(raw) } catch { return null }
  const parsed=filter.safeParse(value)
  if(!parsed.success) return null
  const f=parsed.data
  const criteria:NativeAuditCriterion[]=[]
  if(f.fdateto && (!f.fdatefrom || f.fdatefrom>f.fdateto)) return null
  if(f.fdatefrom) criteria.push({field:'from',value:f.fdatefrom,match:'exact'})
  if(f.fdateto) criteria.push({field:'to',value:f.fdateto,match:'exact'})
  type Field=NativeAuditCriterion['field']
  function pair(a:string|number|undefined,b:string|number|undefined,mode:number|undefined,
    fields:[Field,Field,Field],match:NativeAuditCriterion['match']='exact') {
    if(a===undefined && b===undefined) return mode===undefined
    if(mode===0 && b!==undefined) return false
    if(mode===undefined) return false
    if(a!==undefined) criteria.push({field:mode===0?fields[2]:fields[0],value:String(a),match})
    if(b!==undefined) criteria.push({field:fields[1],value:String(b),match})
    return true
  }
  const match=(['exact','prefix','suffix','contains'] as const)[f.fcallerd_search_type??0]!
  if(f.fcallerd_search_type!==undefined && !f.fcaller && !f.fcalled) return null
  if(!pair(f.fcaller,f.fcalled,f.fcallerd_type,['caller','called','number'],match) ||
     !pair(f.fsipcallerip,f.fsipcalledip,f.fsipcallerdip_type,['sourceIp','destinationIp','ip']) ||
     !pair(f.fsipcallerport,f.fsipcalledport,f.fsipcallerdport_type,['sourcePort','destinationPort','port'])) return null
  if(!pair(f.fcaller_domain,f.fcalled_domain,f.fcallerd_domain_type,['callerDomain','calledDomain','domain'])) return null
  if(f.fsipresponse) criteria.push({field:'sipCode',value:String(f.fsipresponse),match:'exact'})
  for(const [field,least,below] of [['duration',f.fdurationgt,f.fdurationlt],['connectDuration',f.fconnect_durationgt,f.fconnect_durationlt],
    ['pdd',f.fpddgt,f.fpddlt],['ringing',f.fringinggt,f.fringinglt]] as const) {
    if(least!==undefined) criteria.push({field,value:least,match:'atLeast'})
    if(below!==undefined) criteria.push({field,value:below,match:'below'})
  }
  if(f.fsensor_id!==undefined) criteria.push({field:'sensor',value:f.fsensor_id,match:'exact'})
  if(f.fwho_hangup) criteria.push({field:'hangup',value:f.fwho_hangup===1?'caller':'callee',match:'exact'})
  return criteria.length ? criteria : null
}

export function criterionSql({field,value,match}:NativeAuditCriterion) {
  function phone(column:RawBuilder<unknown>) {
    if(match==='exact') return sql`${column}=${value}`
    const pattern=(match==='prefix'?'':'%')+value+(match==='suffix'?'':'%')
    return sql`${column} like ${pattern}`
  }
  const domain=(column:RawBuilder<unknown>)=>sql`(${sql.join(value.split(',').map(item=>sql`${column} like ${item.trim()}`),sql` or `)})`
  // Observed in GUI 2026.9.2: "gt" includes the value, "lt" does not.
  const range=(column:RawBuilder<unknown>)=>match==='atLeast' ? sql`${column}>=${Number(value)}` : sql`${column}<${Number(value)}`
  switch(field) {
    case 'callerDomain': return domain(sql`c.caller_domain`)
    case 'calledDomain': return domain(sql`c.called_domain`)
    case 'domain': return sql`(${domain(sql`c.caller_domain`)} or ${domain(sql`c.called_domain`)})`
    case 'duration': return range(sql`c.duration`)
    case 'connectDuration': return range(sql`c.connect_duration`)
    case 'pdd': return range(sql`c.progress_time`)
    // Ringing time of the stock filter: the whole call minus the connected part.
    case 'ringing': return range(sql`(c.duration-coalesce(c.connect_duration,0))`)
    case 'sensor': return sql`c.id_sensor in (${sql.join(value.split(',').map(Number))})`
    case 'hangup': return sql`c.whohanged=${value}`
    case 'from': return sql`c.calldate>=${value}`
    case 'to': return sql`c.calldate<=${value}`
    case 'caller': return phone(sql`c.caller`)
    case 'called': return phone(sql`c.called`)
    case 'number': return sql`(${phone(sql`c.caller`)} or ${phone(sql`c.called`)})`
    case 'sourceIp': return sql`c.sipcallerip=${ipNumber(value)}`
    case 'destinationIp': return sql`c.sipcalledip=${ipNumber(value)}`
    case 'ip': return sql`(c.sipcallerip=${ipNumber(value)} or c.sipcalledip=${ipNumber(value)})`
    case 'sourcePort': return sql`c.sipcallerport=${Number(value)}`
    case 'destinationPort': return sql`c.sipcalledport=${Number(value)}`
    case 'port': return sql`(c.sipcallerport=${Number(value)} or c.sipcalledport=${Number(value)})`
    case 'sipCode': return sql`c.lastSIPresponseNum=${Number(value)}`
  }
}

export async function replayNativeFilter(trx:Kysely<Schema>,event:{uid:number|null,filter_data:string},
  page:number,zone:string,now=Date.now()):Promise<NativeAuditCalls> {
  const criteria=auditCriteria(event.filter_data)
  if(!criteria) return {rows:[],more:false,unavailable:'filter'}
  const scopes=event.uid && await readAuthorScopes(trx,event.uid)
  if(!scopes) return {rows:[],more:false,unavailable:'author'}
  // As in RecFilter.Utils.fixDateRange, explicit dates take precedence.
  if(!criteria.some(item=>item.field==='from')) {
    try {
      const start=nativeCdrStart(configuredCdrPeriod(),zone,now)
      criteria.unshift({field:'from',value:start.slice(0,19).replace('T',' '),match:'exact'})
    } catch { return {rows:[],more:false,unavailable:'filter'} }
  }
  const result=await sql<NativeAuditCall>`select c.ID,c.calldate,c.caller,c.called from cdr c
    where ${visibilityCondition(scopes,'c')} and ${sql.join(criteria.map(criterionSql),sql` and `)}
    order by c.calldate desc,c.ID desc limit ${nativeAuditSize+1} offset ${(page-1)*nativeAuditSize}`.execute(trx)
  return {criteria,rows:result.rows.slice(0,nativeAuditSize),more:result.rows.length>nativeAuditSize}
}
