import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { bindingLimit, effectiveSensorCount, reasonFits, sensorBindings, type BindingRights,
  type BindingSensor, type NativeChange, type NativeDirectory, type NativeEntry, type SensorBinding } from '../../shared/nativeAccess.ts'
import type { Schema } from './db.ts'

type Kind = NativeChange['kind']
type Column = { source:string, col:string, actions:string, encoding:string|null, engine:string }
type Link = { id:number, owner:number, sensorId:number|null, description:string|null }
const tables = {user:'users_sensors',group:'groups_sensors'}
const owners = {user:'user_id',group:'group_id'}
function reject(statusCode:number):never {
  throw createError({statusCode,statusMessage:'Invalid sensor assignment'})
}

export async function bindingAccess(db:Kysely<Schema>,columns:Column[],stockSensorKey=false) {
  const has=(table:string,keys:string[],action='select')=>keys.every(key=>columns.some(c=>
    c.source===table && c.col===key && c.actions.split(',').includes(action)))
  const readable=has('sensors',stockSensorKey?['id_sensor']:['id','id_sensor']) &&
    has(tables.user,['id',owners.user,'sensor_id','description']) &&
    has(tables.group,['id',owners.group,'sensor_id','description'])
  if(!readable) return null
  const transactional=(table:string)=>columns.some(c=>c.source===table && c.engine==='InnoDB')
  // COLUMNS.PRIVILEGES does not contain table-level DELETE.
  const mine=sql`grantee=concat(quote(substring_index(current_user(),'@',1)),'@',quote(substring_index(current_user(),'@',-1)))`
  const grants=await sql<{target:string}>`
    select table_name as target from information_schema.table_privileges where table_schema=database()
      and table_name in ('users_sensors','groups_sensors') and privilege_type='DELETE' and ${mine}
    union all select '*' from information_schema.schema_privileges
      where table_schema=database() and privilege_type='DELETE' and ${mine}
    union all select '*' from information_schema.user_privileges where privilege_type='DELETE' and ${mine}`.execute(db)
  const rights=(kind:Kind):BindingRights=>{
    const table=tables[kind]
    const encoding=columns.find(c=>c.source===table && c.col==='description')?.encoding
    const writable=[kind==='user'?'users':'groups','sensors',table].every(transactional)
    const descriptions=writable && !!encoding && ['latin1','utf8','utf8mb3','utf8mb4'].includes(encoding)
    return {
      add:writable && has(table,[owners[kind],'sensor_id'],'insert'),
      insertDescription:descriptions && has(table,['description'],'insert'),
      editDescription:descriptions && has(table,['description'],'update'),
      editSensor:writable && has(table,['sensor_id'],'update'),
      remove:writable && grants.rows.some(r=>r.target==='*' || r.target===table),
      latin1:encoding==='latin1',
    }
  }
  return {stockSensorKey,names:has('sensors',['name']),user:rights('user'),group:rights('group')}
}

export function assignBindings(entries:NativeEntry[],links:Link[],known:Set<number>) {
  const grouped=new Map<number,Link[]>()
  for(const row of links) {
    const list=grouped.get(row.owner)??[]
    list.push(row)
    grouped.set(row.owner,list)
  }
  for(const entry of entries) {
    const list=grouped.get(entry.id)??[]
    const parsed=sensorBindings.safeParse(list.map(link=>({
      id:link.id,sensorId:link.sensorId,description:link.description??'',
    })))
    entry.bindings=parsed.success && parsed.data.every(row=>known.has(row.sensorId)) ? parsed.data : null
  }
}

// Read the complete catalog and both sets under the same locks as the
// directory revision. Never expose a truncated set as an unrestricted profile.
export async function readBindings(db:Kysely<Schema>,access:Awaited<ReturnType<typeof bindingAccess>>,
  users:NativeEntry[],groups:NativeEntry[],lock:boolean) {
  if(!access) return null
  const share=lock?sql`lock in share mode`:sql``
  const sensors=(await sql<BindingSensor>`select ${access.stockSensorKey?sql`id_sensor as id`:sql`id`},id_sensor as number,${access.names?sql`name`:sql`null`} as name
    from sensors order by id_sensor limit 5001 ${share}`.execute(db)).rows
  if(sensors.length>5000) return null
  const catalog=sensors.filter(s=>Number.isSafeInteger(s.id) && s.id>0 && Number.isSafeInteger(s.number) && s.number>0)
  const known=new Set(catalog.map(s=>s.id))
  if(known.size!==catalog.length || new Set(catalog.map(s=>s.number)).size!==catalog.length) return null
  const read=async(kind:Kind)=>(await sql<Link>`select id,${sql.ref(owners[kind])} as owner,sensor_id as sensorId,description
    from ${sql.table(tables[kind])} order by id limit 10001 ${share}`.execute(db)).rows
  const direct=await read('user'), inherited=await read('group')
  if(direct.length>10000 || inherited.length>10000) return null
  assignBindings(users,direct,known)
  assignBindings(groups,inherited,known)
  return catalog
}

export function bindingChanges(previous:SensorBinding[],next:SensorBinding[],catalog:BindingSensor[],rights:BindingRights) {
  const remove=previous.filter(row=>!next.some(link=>link.id===row.id))
  if(remove.length && !rights.remove) reject(403)
  const add:SensorBinding[]=[]
  const update:{id:number,values:Record<string,string|number|null>}[]=[]
  for(const row of next) {
    if(!catalog.some(s=>s.id===row.sensorId)) reject(400)
    const old=previous.find(link=>link.id===row.id)
    if(row.id && !old) reject(403)
    if(row.description!==(old?.description??'') && !reasonFits(row.description,rights.latin1)) reject(400)
    if(!row.id || !old) {
      if(!rights.add || (row.description && !rights.insertDescription)) reject(403)
      add.push(row)
      continue
    }
    const values:Record<string,string|number|null>={}
    if(row.sensorId!==old.sensorId) {
      if(!rights.editSensor) reject(403)
      values.sensor_id=row.sensorId
    }
    if(row.description!==old.description) {
      if(!rights.editDescription) reject(403)
      values.description=row.description||null
    }
    if(Object.keys(values).length) update.push({id:row.id,values})
  }
  return {remove,add,update}
}

export function planBindings(change:NativeChange,target:NativeEntry|undefined,directory:NativeDirectory) {
  const {kind,bindings}=change
  if(!bindings && !(change.kind==='user' && target && change.group!==target.group && directory.sensorCatalog)) return
  const access=directory.rights[kind].bindings
  const catalog=directory.sensorCatalog
  if(!access || !catalog || (target && !target.bindings)) reject(403)
  const own=bindings??target?.bindings??[]
  if(change.kind==='user' && change.group!==null) {
    const group=directory.groups.find(row=>row.id===change.group)
    if(!group?.bindings) reject(403)
    if(effectiveSensorCount(own,group.bindings)>bindingLimit) reject(400)
  }
  if(change.kind==='group' && change.id) {
    for(const user of directory.users.filter(row=>row.group===change.id)) {
      if(!user.bindings) reject(403)
      if(effectiveSensorCount(user.bindings,own)>bindingLimit) reject(400)
    }
  }
  if(bindings) return bindingChanges(target?.bindings??[],bindings,catalog,access)
}

// The owner and every existing binding have been locked and revision-checked.
// Never replace a complete set to update just one description.
export async function writeBindings(db:Kysely<Schema>,kind:Kind,owner:number,plan:ReturnType<typeof bindingChanges>) {
  if(!Number.isSafeInteger(owner) || owner<1) reject(409)
  const table=sql.table(tables[kind]), key=sql.ref(owners[kind])
  for(const row of plan.remove) {
    const result=await sql`delete from ${table} where ${key}=${owner} and id=${row.id}`.execute(db)
    if(result.numAffectedRows!==BigInt(1)) reject(409)
  }
  for(const row of plan.update) {
    const fields=Object.entries(row.values).map(([name,value])=>sql`${sql.ref(name)}=${value}`)
    const result=await sql`update ${table} set ${sql.join(fields)} where ${key}=${owner} and id=${row.id}`.execute(db)
    if(result.numAffectedRows!==BigInt(1)) reject(409)
  }
  for(const row of plan.add) {
    const result=await (row.description
      ? sql`insert into ${table} (${key},sensor_id,description) values (${owner},${row.sensorId},${row.description})`
      : sql`insert into ${table} (${key},sensor_id) values (${owner},${row.sensorId})`).execute(db)
    if(result.numAffectedRows!==BigInt(1)) reject(409)
  }
}
