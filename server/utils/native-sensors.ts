import { deletePrivilege } from './native-privileges.ts'
import { createHash } from 'node:crypto'
import { createError,isError } from 'h3'
import { sql,type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { SensorConfig,RegistryRights } from '../../shared/sensor-status.ts'
import { ensureManagerPair, managerHost } from './native-manager.ts'

type StockSensor={pk:number,id:number|null,name:string|null,host:string|null,port:number|null,disabled:number|null}
type Change={revision:number,sensors:SensorConfig[]}
type Meta={keyType:string,col:string,actions:string,transactional:number,removable:number}
const columns=['id_sensor','name','host','port','disable']
function fail(statusCode:number):never {throw createError({statusCode,statusMessage:'Sensor registry unavailable'})}

export function projectSensors(rows:StockSensor[]) {
  const sensors:SensorConfig[]=[]
  const ids=new Set<number>()
  for(const row of rows) {
    if(row.id==null||!Number.isSafeInteger(row.id)||row.id<=0||row.id>65535) continue
    if(ids.has(row.id)) fail(409)
    ids.add(row.id)
    const valid=managerHost.safeParse(row.host).success && !!row.port && row.port>0 && row.port<=65535
    sensors.push({id:row.id,name:row.name||'#'+row.id,host:row.host??'',port:row.port??0,
      enabled:valid && (row.disabled==null||row.disabled===0)})
  }
  return sensors
}

// Keep unnumbered rows out of the editor. Undefined means the registry
// is ambiguous or invalid, null means there is no explicit unnumbered row.
export function unnumberedSensor(rows:StockSensor[]) {
  const others=rows.filter(s=>s.id==null || s.id<=0 || s.id>65535 || !Number.isSafeInteger(s.id))
  if(!others.length) return null
  const row=others[0]
  if(!row || others.length!==1 || (row.id!=null && row.id!==0)) return
  if(!row.host || !managerHost.safeParse(row.host).success || !row.port || row.port<1 || row.port>65535 ||
      (row.disabled!=null && row.disabled!==0)) return
  return {id:0,name:row.name||'Manager',host:row.host,port:row.port,enabled:true}
}

export function singleSensorEdit(before:SensorConfig[],after:SensorConfig[],rights:RegistryRights) {
  const removed=before.filter(row=>!after.some(n=>n.id===row.id))
  const changes=after.filter(row=>{
    const current=before.find(old=>old.id===row.id)
    return !current || current.name!==row.name || current.host!==row.host || current.port!==row.port || current.enabled!==row.enabled
  })
  if(removed.length+changes.length!==1) fail(409)
  const target=removed[0]??changes[0]!
  const action=removed.length?'remove':before.some(row=>row.id===target.id)?'edit':'add'
  if(!rights[action]) fail(403)
  return {action,target} as const
}

const references=['billing_customer_assignment_sensors','billing_operator_assignment_sensors','customer_country_prefix_sensors',
  'filter_domain_sensors','filter_ip_sensors','filter_sip_header_sensors','filter_telnum_sensors',
  'groups_sensors','hostname_sensors','users_sensors']
async function unassigned(db:Kysely<Schema>,pk:number,key:string) {
  const links=await sql<{child:string,col:string}>`select table_name child,column_name col
    from information_schema.key_column_usage where referenced_table_schema=database()
      and referenced_table_name='sensors' and referenced_column_name=${key} and table_schema=database()`.execute(db)
  if(links.rows.length!==references.length || references.some(name=>!links.rows.some(r=>r.child===name))) fail(403)
  for(const {child,col} of links.rows) {
    if(col!==(child.startsWith('billing_')?'id_sensor':'sensor_id')) fail(403)
    if((await sql`select 1 from ${sql.table(child)} where ${sql.ref(col)}=${pk} limit 1 lock in share mode`.execute(db)).rows.length) fail(409)
  }
}

export async function nativeRegistry(db:Kysely<Schema>,change?:Change) {
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const meta=(await sql<Meta>`select c.column_name col,c.column_key keyType,c.privileges actions,t.engine='InnoDB' transactional,
        ${deletePrivilege('sensors')} removable
      from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
      where c.table_schema=database() and c.table_name='sensors'`.execute(trx)).rows
    const has=(keys:string[],action:string)=>keys.every(k=>meta.some(m=>m.col===k&&m.actions.split(',').includes(action)))
    const stock=meta.some(m=>m.col==='id_sensor' && m.keyType==='PRI')
    const key=stock?'id_sensor':'id'
    const canDisable=!stock || meta.some(m=>m.col==='disable')
    const fields=canDisable?columns:columns.slice(0,4)
    if(!has([...fields,key],'select')) {
      if(change) fail(403)
      return {revision:1,sensors:[],unnumbered:undefined,native:{edit:false,add:false,remove:false,skipped:0,canDisable:false}}
    }
    const writable=Number(meta[0]?.transactional)===1
    const read=async()=>{
      const rows=(await sql<StockSensor>`select ${sql.ref(key)} pk,id_sensor as id,name,host,port,${canDisable?sql`disable`:sql`null`} disabled from sensors
        order by id_sensor limit 501 ${change?sql`for update`:sql``}`.execute(trx)).rows
      if(rows.length>500) fail(413)
      const sensors=projectSensors(rows)
      const editable=writable && sensors.length<=32
      const native={skipped:rows.length-sensors.length,canDisable,add:editable&&sensors.length<32&&has(fields,'insert'),
        edit:editable&&has(fields.slice(1),'update'),remove:editable&&Number(meta[0]?.removable)===1}
      const revision=createHash('sha256').update(JSON.stringify([rows,native])).digest().readUIntBE(0,6)||1
      return {rows,registry:{revision,sensors,native,unnumbered:unnumberedSensor(rows)}}
    }
    if(change && !meta.some(m=>Number(m.removable)===1||m.actions.split(',').some(a=>a==='update'||a==='insert'))) fail(403)
    const {rows,registry}=await read()
    if(!change) return registry
    if(registry.revision!==change.revision) fail(409)
    const {target,action}=singleSensorEdit(registry.sensors,change.sensors,registry.native)
    const pk=rows.find(row=>row.id===target.id)?.pk
    if(action==='remove') {
      if(!pk) fail(409)
      await unassigned(trx,pk,key)
      await sql`delete from sensors where ${sql.ref(key)}=${pk} and id_sensor=${target.id}`.execute(trx)
    } else {
      if(!canDisable && !target.enabled) fail(400)
      if(!managerHost.safeParse(target.host).success || target.port<1 || target.port>65535) fail(400)
      if(target.enabled) {
        try { await ensureManagerPair(trx) } catch { fail(422) }
      }
      if(action==='add') {
        await sql`insert into sensors(id_sensor,name,host,port${canDisable?sql`,disable`:sql``}) values
          (${target.id},${target.name},${target.host},${target.port}${canDisable?sql`,${Number(!target.enabled)}`:sql``})`.execute(trx)
      } else {
        await sql`update sensors set name=${target.name},host=${target.host},port=${target.port}
          ${canDisable?sql`,disable=${Number(!target.enabled)}`:sql``} where ${sql.ref(key)}=${pk} and id_sensor=${target.id}`.execute(trx)
      }
    }
    const after=(await read()).registry
    if(after.sensors.length!==change.sensors.length || change.sensors.some(s=>!after.sensors.some(r=>r.id===s.id &&
      r.name===s.name && r.host===s.host && r.port===s.port && r.enabled===s.enabled))) fail(409)
    return after
  }).catch((e:unknown)=>{if(isError(e))throw e;fail(503)})
}
