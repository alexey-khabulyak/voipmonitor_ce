import { deletePrivilege } from './native-privileges.ts'
import { recordNativeActivity } from './native-audit-write.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sql,type Kysely } from 'kysely'
import { createError,isError } from 'h3'
import { tables,type RuleKind } from '../../shared/capture.ts'
import { dotted,ipNumber } from '../../shared/ipRanges.ts'
import { actionKeys,allowedKinds,ruleData,type RuleData,type RuleList,type StockChange } from '../../shared/nativeCapture.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import type { SensorConfig } from '../../shared/sensor-status.ts'

type Raw=Record<string,unknown> & {id:number}
type Meta={tbl:string,col:string,actions:string,transactional:number,removable:number}
const conditions={ip:['ip','mask'],number:['prefix','fixed_len'],domain:['domain'],header:['header','content','content_type']}
function fail(statusCode:number):never {throw createError({statusCode,statusMessage:'Capture rule unavailable'})}
export function decodeRule(kind:RuleKind,row:Raw,sensorIds:number[]):RuleData|null {
  if(row.enabled!==0 && row.enabled!==1 || kind==='number' && Number(row.fixed_len??0)!==0) return null
  const actions=Object.fromEntries(actionKeys.map(k=>[k,row[k]??null]))
  const value=kind==='ip' ? typeof row.ip==='number'?dotted(row.ip)+'/'+row.mask:null :
    kind==='number'?row.prefix:kind==='domain'?row.domain:row.content
  const result=ruleData.safeParse({kind,value,enabled:row.enabled===1,actions,sensorIds,note:row.note??'',
    ...kind==='header'?{header:row.header,mode:row.content_type,direction:0}:{direction:row.direction??0,header:'',mode:'strict'}})
  return result.success?result.data:null
}

export function encodeRule(rule:RuleData) {
  const values:Record<string,string|number|null>={enabled:Number(rule.enabled),note:rule.note||null,...rule.actions}
  if(rule.kind!=='header') values.direction=rule.direction
  if(rule.kind==='ip') {
    const [ip,bits]=rule.value.split('/')
    values.ip=ipNumber(ip!)
    values.mask=Number(bits??32)
  } else if(rule.kind==='number') {values.prefix=rule.value;values.fixed_len=0}
  else if(rule.kind==='domain') values.domain=rule.value
  else {values.header=rule.header;values.content=rule.value;values.content_type=rule.mode}
  return values
}

export function overlappingRule(a:RuleData,b:RuleData) {
  if(!a.enabled || !b.enabled || a.kind!==b.kind || a.header.toLowerCase()!==b.header.toLowerCase()) return false
  const normalize=(r:RuleData)=>r.kind==='ip'?r.value.replace(/\/32$/,''):r.kind==='domain'?r.value.toLowerCase():r.value
  return normalize(a)===normalize(b) && (!a.sensorIds.length || !b.sensorIds.length || a.sensorIds.some(i=>b.sensorIds.includes(i)))
}

const baseFields=['id','enabled','note','changed_at','direction']
const guardFields=['remove_at','disable_at','no_permanent','natalias','natalias_inheritance','spool_2','script','mos_lqo']
const names=(keys:string[])=>sql.join(keys.map(k=>sql.ref(k)))
type Link={ruleId:number,sensorId:number|null,other:number|null}
export function linkedIds(rows:Link[],known:Set<number>) {
  const ids=new Set<number>()
  for(const row of rows) {
    if(row.other!=null || row.sensorId==null || !known.has(row.sensorId) || ids.has(row.sensorId)) return null
    ids.add(row.sensorId)
  }
  return [...ids].sort((a,b)=>a-b)
}

async function listRules(db:Kysely<Schema>,actor:ServerIdentity,lock:boolean):Promise<RuleList> {
  const kinds=allowedKinds(actor.nativeActions?.captureMask??0)
  if(actor.provider!=='voipmonitor'||actor.restricted||actor.numberMask||actor.pending||actor.scopes?.length||
    !actor.grants.includes('capture') || !kinds.length) fail(403)
  const catalog=kinds.flatMap(k=>[tables[k],tables[k]+'_sensors'])
  const meta=(await sql<Meta>`select c.table_name tbl,c.column_name col,c.privileges actions,t.engine='InnoDB' transactional,
    ${deletePrivilege()} removable
    from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
    where c.table_schema=database() and c.table_name in (${sql.join(['sensors',...catalog])})`.execute(db)).rows
  const has=(table:string,keys:string[],action='select')=>keys.every(key=>meta.some(m=>m.tbl===table && m.col===key && m.actions.split(',').includes(action)))
  const links=(await sql<{child:string,parent:string,col:string,ref:string,mode:string}>`
    select k.table_name child,k.referenced_table_name parent,k.column_name col,k.referenced_column_name ref,r.delete_rule mode
    from information_schema.key_column_usage k join information_schema.referential_constraints r using(constraint_schema,constraint_name,table_name)
    where k.table_schema=database() and k.referenced_table_schema=database()
    and (k.table_name in (${sql.join(catalog)}) or k.referenced_table_name in (${sql.join(catalog)}))`.execute(db)).rows
  const suffix=lock?sql`lock in share mode`:sql``
  const key=actor.stockSensorKey?'id_sensor':'id'
  const sensors=has('sensors',[key,'id_sensor','name'])?(await sql<RuleList['sensors'][number]>`
    select ${sql.ref(key)} pk,id_sensor as id,coalesce(name,'') name from sensors where id_sensor>0 order by id limit 501 ${suffix}`.execute(db)).rows:[]
  if(sensors.length>500) fail(413)
  const known=new Set(sensors.map(s=>s.pk))
  const rights:RuleList['rights']={}
  const rows:RuleList['rows']=[]
  const version=createHash('sha256').update(JSON.stringify([actor.id,sensors]))
  for(const kind of kinds) {
    const table=tables[kind],join=table+'_sensors',fk=table+'_id'
    const keys=actionKeys.filter(k=>has(table,[k]))
    const fields=[...baseFields,...conditions[kind],...keys,...guardFields]
    if(!has(table,fields)||!keys.length) continue
    const fkOk=links.some(r=>r.child===join&&r.col===fk&&r.parent===table&&r.ref==='id'&&r.mode==='CASCADE') &&
      links.filter(r=>r.parent===table).length===1 &&
      links.some(r=>r.child===join&&r.col==='sensor_id'&&r.parent==='sensors'&&r.ref===key&&r.mode==='RESTRICT')
    const readable=has(join,[fk,'sensor_id',...kind==='ip'?['sensor_id_2']:[]])
    const writable=readable && fkOk && has('sensors',[key,'id_sensor','name']) && keys.length===actionKeys.length &&
      !actor.nativeActions?.captureReadOnly &&
      [table,join,'sensors'].every(name=>meta.some(m=>m.tbl===name && m.transactional))
    const insertLinks=has(join,[fk,'sensor_id'],'insert')
    const bindings=writable && insertLinks && meta.some(m=>m.tbl===join && m.removable)
    const mutable=fields.filter(k=>k!=='id' && !guardFields.includes(k) && (kind!=='header'||k!=='direction'))
    rights[kind]={keys,bindings,add:writable && insertLinks && has(table,mutable,'insert'),
      edit:writable && has(table,mutable,'update'),remove:writable && meta.some(m=>m.tbl===table && m.removable)}
    const raw=(await sql<Raw>`select ${names(fields)} from ${sql.table(table)} order by id limit 501 ${suffix}`.execute(db)).rows
    if(raw.length>500) fail(413)
    const refs=readable?(await sql<Link>`select ${sql.ref(fk)} ruleId,sensor_id sensorId,
      ${kind==='ip'?sql`sensor_id_2`:sql`null`} other from ${sql.table(join)} order by ${sql.ref(fk)},sensor_id limit 5001 ${suffix}`.execute(db)).rows:[]
    if(refs.length>5000) fail(413)
    version.update(JSON.stringify([kind,raw,refs]))
    for(const row of raw) {
      const ids=readable?linkedIds(refs.filter(r=>r.ruleId===row.id),known):null
      const extra=guardFields.some(k=>row[k]!=null && row[k]!==0 && row[k]!=='')
      const data=ids && !extra ? decodeRule(kind,row,ids) : null
      rows.push({id:row.id,kind,data})
    }
  }
  return {sensors,rows,rights,revision:version.update(JSON.stringify(rights)).digest('hex'),
    reload:!!actor.nativeActions?.captureReload && actor.grants.includes('sensors') && !actor.nativeActions?.captureReadOnly && !!Object.keys(rights).length}
}

async function changeRule(db:Kysely<Schema>,state:RuleList,input:Exclude<StockChange,{action:'reload'}>) {
  const kind=input.action==='save'?input.data.kind:input.kind
  const rights=state.rights[kind]
  const table=tables[kind],join=table+'_sensors',fk=table+'_id'
  const current=state.rows.find(r=>r.kind===kind && r.id===input.id)
  if(!rights || (input.id && !current?.data)) fail(403)
  if(input.action==='remove') {
    if(!rights.remove) fail(403)
    const result=await sql`delete from ${sql.table(table)} where id=${input.id}`.execute(db)
    if(result.numAffectedRows!==1n) fail(409)
    return
  }
  const rule=input.data
  if(!rights[input.id?'edit':'add'] || rule.sensorIds.some(pk=>!state.sensors.some(s=>s.pk===pk)) ||
    actionKeys.some(k=>!rights.keys.includes(k) && rule.actions[k]!==null)) fail(403)
  if(state.rows.some(r=>r!==current && r.data && overlappingRule(rule,r.data))) fail(409)
  const ids=[...rule.sensorIds].sort((a,b)=>a-b)
  const modifyLinks=!current || !isDeepStrictEqual(ids,current.data?.sensorIds)
  if(current && modifyLinks && !rights.bindings) fail(403)
  const values=encodeRule(rule)
  for(const key of actionKeys) if(!rights.keys.includes(key)) delete values[key]
  let id=input.id
  if(id) {
    await sql`update ${sql.table(table)} set ${sql.join(Object.entries(values).map(([k,v])=>sql`${sql.ref(k)}=${v}`))},
      changed_at=utc_timestamp() where id=${id}`.execute(db)
  } else {
    const result=await sql`insert into ${sql.table(table)} (${names(Object.keys(values))},changed_at)
      values (${sql.join(Object.values(values))},utc_timestamp())`.execute(db)
    id=Number(result.insertId)
    if(!Number.isSafeInteger(id)||id<1) fail(409)
  }
  if(modifyLinks) {
    if(current) await sql`delete from ${sql.table(join)} where ${sql.ref(fk)}=${id}`.execute(db)
    if(ids.length) await sql`insert into ${sql.table(join)} (${sql.ref(fk)},sensor_id)
      values ${sql.join(ids.map(pk=>sql`(${id},${pk})`))}`.execute(db)
  }
  return id
}

export function captureReloadTargets(expected:RuleList['sensors'],sensors:SensorConfig[]) {
  // The registry is read after the rule transaction. Do not send a command
  // to sensors added since the operator confirmed the list.
  const known=new Set(expected.map(s=>s.id))
  if(known.size!==sensors.length || sensors.some(s=>!known.has(s.id))) fail(409)
  const enabled=sensors.filter(s=>s.enabled)
  if(!enabled.length) fail(422)
  return {enabled,skipped:sensors.filter(s=>!s.enabled).map(s=>s.id)}
}

export async function nativeCapture(db:Kysely<Schema>,actor:ServerIdentity,input?:StockChange) {
  try {
    const result=await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const state=await listRules(trx,actor,!!input)
      if(!input) return state
      if(state.revision!==input.revision) fail(409)
      if(input.action==='reload') {
        if(!state.reload) fail(403)
        return state
      }
      const id=await changeRule(trx,state,input)
      const next=await listRules(trx,actor,true)
      if(input.action==='save') {
        const expected={...input.data,sensorIds:[...input.data.sensorIds].sort((a,b)=>a-b)}
        if(expected.kind==='ip'&&!expected.value.includes('/')) expected.value+='/32'
        const restored=next.rows.find(r=>r.kind===expected.kind && r.id===id)
        if(!isDeepStrictEqual(restored?.data,expected)) fail(409)
      }
      // The GUI has codes for creating, deleting and editing rules, but
      // none for a Manager reload. Do not copy SIP match values into reason.
      const activity=input.action==='remove' ? 102 : input.id ? 103 : 101
      await recordNativeActivity(trx,actor,{activity})
      return next
    })
    if(input?.action==='reload') {
      const registry=await nativeRegistry(db)
      if(registry.native.skipped) fail(409)
      const {enabled,skipped}=captureReloadTargets(result.sensors,registry.sensors)
      await refreshManagers(enabled.map(managerEndpoint),reloadCaptureRules)
      return {...result,skippedSensors:skipped}
    }
    return result
  } catch(e) {if(isError(e))throw e;fail(503)}
}
