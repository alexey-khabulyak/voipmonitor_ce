import type { LiveCall } from '../../shared/live.ts'
import { mapNodeLookup, type CallMapData, type GeoPlace } from '../../shared/callMap.ts'
import type { IpAlias } from '../../shared/ipAliases.ts'

type Leg = Pick<LiveCall, 'source' | 'destination' | 'sourcePlace' | 'destinationPlace'>
export type LiveSelection = Partial<Pick<Leg,'source' | 'destination'>>

export function liveDistribution(rows: Leg[], side: 'source' | 'destination') {
  const counts = new Map<string,number>()
  for (const row of rows) counts.set(row[side], (counts.get(row[side]) ?? 0) + 1)
  return Array.from(counts, ([ip,count]) => ({ ip, count, share:count * 100 / rows.length }))
    .sort((a,b) => b.count - a.count || a.ip.localeCompare(b.ip,'en',{numeric:true}))
}

export function liveRoutes(rows: Leg[], aliases: IpAlias[], database?: string) {
  const places = new Map<string,GeoPlace>()
  const addresses = new Set<string>()
  const pairs = new Map<string,{ source:string, destination:string, count:number }>()
  for (const { source, destination, sourcePlace, destinationPlace } of rows) {
    if (source) addresses.add(source)
    if (destination) addresses.add(destination)
    if (sourcePlace) places.set(source, sourcePlace)
    if (destinationPlace) places.set(destination, destinationPlace)
    const key = source + '>' + destination
    const pair = pairs.get(key)
    if (pair) pair.count++
    else pairs.set(key, { source, destination, count:1 })
  }
  // Pin numbers and geometry stay stable when only the traffic volume changes.
  const resolve = mapNodeLookup(aliases, ip => places.get(ip))
  const nodes = [...addresses].sort().map(ip => resolve(ip,null))
  const index = new Map(nodes.map((node,i) => [node.address,i]))
  const links = [...pairs.entries()].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)
  const data: CallMapData = {
    database:database ?? null, nodes,
    routes:links.map(([,pair]) => ({
      kind:'SIP', from:index.get(pair.source) ?? null, to:index.get(pair.destination) ?? null
    }))
  }
  return { data, pairs:links.map(([,pair]) => pair).sort((a,b) => b.count - a.count) }
}
