import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { aliasLimit } from '../../shared/ipAliases.ts'
import { aliasConflict, aliasNameFits, nativeAliasFields, type NativeAliasChange, type NativeAliases } from '../../shared/nativeAliases.ts'
import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import type { Schema } from './db.ts'

type Column = { source:string, col:string, actions:string, encoding:string|null, engine:string, kind:string }
type Host = {id:number, name:string|null, ip:string|null, mask:number|null, port:number, color:string|null}
type Binding = { host:number|null, sensor:number|null }

function fail(statusCode:number):never {
  throw createError({statusCode,statusMessage:'IP Lookup unavailable'})
}

export function nativeAliasRights(columns:Column[], deletable:string[]) {
  const has = (table:string, fields:string[], verb:string) => fields.every(field=>columns.some(c=>
    c.source===table && c.col===field && c.actions.split(',').includes(verb)))
  const fields = ['name','ip','mask','port','color']
  const binding = ['hostname_id','sensor_id']
  const encoding = columns.find(c=>c.source==='hostname' && c.col==='name')?.encoding
  const writable = columns.every(c=>c.engine==='InnoDB') && !!encoding &&
    ['latin1','utf8','utf8mb3','utf8mb4'].includes(encoding) &&
    columns.some(c=>c.source==='hostname' && c.col==='ip' && c.kind==='int')
  const insertLinks = has('hostname_sensors',binding,'insert')
  const deleteLinks = deletable.includes('hostname_sensors')
  return {
    latin1:encoding==='latin1',
    rights:{
      create:writable && insertLinks && has('hostname',fields,'insert'),
      edit:writable && insertLinks && deleteLinks && has('hostname',fields,'update'),
      delete:writable && deleteLinks && deletable.includes('hostname'),
    },
  }
}

async function snapshot(db:Kysely<Schema>, access:ReturnType<typeof nativeAliasRights>, lock:boolean,stockSensorKey=false):Promise<NativeAliases> {
  // Lock the ordered ranges through commit. Concurrent inserts and sensor changes
  // must not turn a sensor-specific name into a global name.
  const share = lock ? sql`lock in share mode` : sql``
  const sensors = (await sql<NativeAliases['sensors'][number]>`select ${stockSensorKey?sql`id_sensor as id`:sql`id`}, id_sensor as number, name from sensors
    order by id limit ${aliasLimit+1} ${share}`.execute(db)).rows
  const hosts = (await sql<Host>`select id,name,inet_ntoa(ip) as ip,mask,port,color from hostname
    order by id limit ${aliasLimit+1} ${share}`.execute(db)).rows
  const links = (await sql<Binding>`select hostname_id as host,sensor_id as sensor from hostname_sensors
    order by hostname_id,sensor_id limit ${aliasLimit+1} ${share}`.execute(db)).rows
  if ([hosts,links,sensors].some(rows=>rows.length>aliasLimit)) fail(413)
  const ids = new Set(sensors.map(s=>s.id))
  const byHost = new Map<number,number[]>()
  const global = new Set<number>()
  for (const link of links) {
    if (link.host===null || (link.sensor!==null && !ids.has(link.sensor))) fail(409)
    const group = byHost.get(link.host) ?? []
    // GUI sentinel -2 is a real row with a NULL sensor_id. It matches every
    // sensor, even when additional explicit keys are stored on this host.
    if (link.sensor===null) global.add(link.host)
    else group.push(link.sensor)
    byHost.set(link.host,group)
  }
  const rows = hosts.map(h=>{
    const hex = h.color?.replace(/^#/,'')
    const entry = {name:h.name??'', ip:h.ip??'', mask:h.mask, port:h.port || null,
      color:hex ? '#' + hex : '', sensors:global.has(h.id)?[]:byHost.get(h.id)??[]}
    byHost.delete(h.id)
    const parsed = nativeAliasFields.safeParse(entry)
    const supported = parsed.success && parsed.data.name===h.name && aliasNameFits(entry.name,access.latin1)
    return { ...entry, id:h.id, supported }
  })
  if (byHost.size) fail(409)
  if (rows.reduce((n,r)=>n+Math.max(1,r.sensors.length),0)>aliasLimit) fail(413)
  const revision = createHash('sha256').update(JSON.stringify([hosts,links,sensors])).digest('hex')
  return {...access,revision,sensors,rows:rows.sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id)}
}

export async function nativeAliasDirectory(db:Kysely<Schema>, actor:ServerIdentity, change?:NativeAliasChange) {
  if (actor.provider!=='voipmonitor' || !actor.grants.includes('aliases') || !unrestrictedAccount(actor) || actor.pending) fail(403)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const columns = await sql<Column>`select c.table_name as source,c.column_name as col,c.privileges as actions,
          c.character_set_name as encoding,t.engine as engine,c.data_type as kind
        from information_schema.columns c join information_schema.tables t
          on t.table_schema=c.table_schema and t.table_name=c.table_name
        where c.table_schema=database() and c.table_name in ('hostname','hostname_sensors')`.execute(trx)
      // DELETE is never listed in COLUMNS.PRIVILEGES. Check only this connection's
      // grants, even if the account can see privileges belonging to other users.
      const mine = sql`grantee=concat(quote(substring_index(current_user(),'@',1)),'@',quote(substring_index(current_user(),'@',-1)))`
      const deletions = await sql<{target:string}>`
        select table_name as target from information_schema.table_privileges
          where table_schema=database() and table_name in ('hostname','hostname_sensors') and privilege_type='DELETE' and ${mine}
        union all select '*' from information_schema.schema_privileges
          where table_schema=database() and privilege_type='DELETE' and ${mine}
        union all select '*' from information_schema.user_privileges where privilege_type='DELETE' and ${mine}`.execute(trx)
      const tables = deletions.rows.map(row=>row.target)
      const access = nativeAliasRights(columns.rows,tables.includes('*') ? ['hostname','hostname_sensors'] : tables)
      if (change && !access.rights[change.action]) fail(403)
      const before = await snapshot(trx,access,!!change,actor.stockSensorKey)
      if (!change) return before
      if (before.revision!==change.revision) fail(409)
      let id = change.action==='create' ? undefined : change.id
      if (id && !before.rows.some(row=>row.id===id && row.supported)) fail(409)
      if (change.action==='delete') {
        await sql`delete from hostname_sensors where hostname_id=${change.id}`.execute(trx)
        await sql`delete from hostname where id=${change.id}`.execute(trx)
      } else {
        const data = change.data
        if (!aliasNameFits(data.name,access.latin1)) fail(400)
        if (data.sensors.some(key=>!before.sensors.some(sensor=>sensor.id===key))) fail(409)
        if (before.rows.some(row=>row.id!==id && aliasConflict(row,data))) fail(409)
        const color = data.color.slice(1).toUpperCase() || null
        const mask = data.mask ?? 0
        const original = before.rows.find(row=>row.id===id)
        // Keep the original NULL, mixed and empty representations on unrelated edits.
        const rebind = !original || original.sensors.length!==data.sensors.length ||
          !original.sensors.every(sensor=>data.sensors.includes(sensor))
        if (id) {
          await sql`update hostname set name=${data.name},ip=inet_aton(${data.ip}),mask=${mask},
            port=${data.port??0},color=${color} where id=${id}`.execute(trx)
          if (rebind) await sql`delete from hostname_sensors where hostname_id=${id}`.execute(trx)
        } else {
          const created = await sql`insert into hostname(name,ip,mask,port,color)
            values(${data.name},inet_aton(${data.ip}),${mask},${data.port??0},${color})`.execute(trx)
          id = Number(created.insertId)
          if (!Number.isSafeInteger(id) || id<1) fail(503)
        }
        if (rebind && data.sensors.length) {
          const links = data.sensors.map(sensor=>sql`(${id},${sensor})`)
          await sql`insert into hostname_sensors(hostname_id,sensor_id) values ${sql.join(links)}`.execute(trx)
        }
      }
      const after = await snapshot(trx,access,true,actor.stockSensorKey)
      const saved = after.rows.find(row=>row.id===id)
      if (change.action==='delete' ? !!saved : !saved || saved.name!==change.data.name ||
        saved.ip!==change.data.ip || saved.mask!==(change.data.mask??0) || saved.port!==change.data.port ||
        saved.color.toLowerCase()!==change.data.color.toLowerCase() || saved.sensors.length!==change.data.sensors.length ||
        !change.data.sensors.every(sensor=>saved.sensors.includes(sensor))) fail(409)
      return after
    })
  } catch (error) {
    if (isError(error)) throw error
    if (['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes((error as {code?:string}).code??'')) fail(409)
    fail(503)
  }
}
