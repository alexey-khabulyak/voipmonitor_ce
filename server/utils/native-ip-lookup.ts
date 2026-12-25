import { z } from 'zod'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { ServerIdentity as Identity } from './unrestricted.ts'
import { aliasLimit, aliasNetwork, type HostLabel } from '../../shared/ipAliases.ts'
import { nativeAliasFields } from '../../shared/nativeAliases.ts'

type Rule = { id:number, name:string|null, ip:string|null, mask:number|null, port:number, color:string|null,
  binding:number|null, sensor:number|null }
type Lookup = (sensor:number|null, endpoint:string|null, port?:number|null) => HostLabel|undefined

// hostname_sensors references sensors.id. Only sensors.id_sensor can be compared to CDR.
export function nativeHostLookup(rows: Rule[]): Lookup {
  // A blank GUI mask is stored as zero and matches only the host. A port
  // can qualify an entire network, including one entered with host bits set.
  const entries = new Map<string,HostLabel|null>()
  const masks = new Set<number>()
  const key = (net:number, mask:number, port:number, sensor:number|null)=>[net,mask,port,sensor].join(':')
  for (const row of rows) {
    if (row.binding !== null && row.sensor === null) continue
    const hex = row.color?.replace(/^#/,'')
    const result = nativeAliasFields.safeParse({name:row.name,ip:row.ip,mask:row.mask,port:row.port||null,sensors:[],
      color:hex && /^[a-f0-9]{6}$/i.test(hex) ? '#'+hex : ''})
    if (!result.success) continue
    const {name,ip,mask,color}=result.data
    const prefix=mask||32
    const id=key(aliasNetwork(ip,prefix),prefix,row.port,row.binding===null?null:row.sensor)
    entries.set(id,entries.has(id)?null:{name,color})
    masks.add(prefix)
  }
  const prefixes=[...masks].sort((a,b)=>b-a)
  const ipv4=z.ipv4()
  return (sensor,address,port)=>{
    if (!address || !entries.size) return
    const [ip,embedded,extra]=address.split(':')
    if (!ip || extra!==undefined || (embedded!==undefined && !/^\d{1,5}$/.test(embedded)) || !ipv4.safeParse(ip).success) return
    const selected=port || Number(embedded)
    for (const prefix of prefixes) {
      const net=aliasNetwork(ip,prefix)
      for (const target of selected ? [selected,0] : [0]) {
        const match=entries.get(key(net,prefix,target,sensor)) ?? entries.get(key(net,prefix,target,null))
        if (match) return match
      }
    }
  }
}

export async function nativeHostLabels(db:Kysely<Schema>, actor:Identity):Promise<Lookup|undefined> {
  if (actor.provider !== 'voipmonitor' || !actor.grants.includes('calls') ||
      actor.nativeActions?.simpleCdr || actor.numberMask) return
  try {
    const result = await sql<Rule>`select h.id, h.name, inet_ntoa(h.ip) as ip, h.mask, h.port, h.color,
        case when b.sensor_id is null then null else b.hostname_id end as binding, s.id_sensor as sensor
      from hostname h left join hostname_sensors b on b.hostname_id=h.id
      left join sensors s on ${actor.stockSensorKey?sql`s.id_sensor`:sql`s.id`}=b.sensor_id
      limit ${aliasLimit+1}`.execute(db)
    if (result.rows.length <= aliasLimit) return nativeHostLookup(result.rows)
  } catch {
    // Missing GUI tables or grants must not prevent the call itself from opening.
  }
}

type Party = { id_sensor:number|null, source:string|null, destination:string|null, sourcePort:number|null, destinationPort:number|null }
export async function labelCallRows<T extends Party>(db:Kysely<Schema>, actor:Identity, rows:T[]):
    Promise<(T & {sourceLabel?:HostLabel, destinationLabel?:HostLabel})[]> {
  const lookup = rows.length && await nativeHostLabels(db,actor)
  return lookup ? rows.map(row=>({...row, sourceLabel:lookup(row.id_sensor,row.source,row.sourcePort),
    destinationLabel:lookup(row.id_sensor,row.destination,row.destinationPort)})) : rows
}
