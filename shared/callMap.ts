import { z } from 'zod'
import { aliasTarget, buildAliasLookup, type Coordinates, type IpAlias } from './ipAliases.ts'

export interface Endpoints {
  source: string | null
  sport: number | null
  destination: string | null
  dport: number | null
}
export type GeoPlace = Coordinates & { en: string, ru: string }
export interface MapNode {
  address: string
  port: number | null
  name?: string
  color?: string
  location?: Coordinates
  via?: string
  city?: { en: string, ru: string }
  public: boolean
}
export type MapRoute = { kind: 'SIP' | 'RTP' | 'proxy', from: number | null, to: number | null }
export type CallMapData = { nodes: MapNode[], routes: MapRoute[], database: string | null }

// Never ask the city database to position local, documentation or reserved IPv4 space.
export function isPublicIp(ip: string) {
  if (!z.ipv4().safeParse(ip).success) return false
  const [a,b,c] = ip.split('.').map(Number) as [number, number, number, number]
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 ||
      (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113))
}

export function mapNodeLookup(aliases: IpAlias[], locate: (address: string) => GeoPlace | undefined) {
  const match = buildAliasLookup(aliases)
  const positioned = buildAliasLookup(aliases.filter(a => a.location))
  return (address: string, port: number | null): MapNode => {
    const alias = match(address, port)
    const manual = positioned(address, port)
    const node: MapNode = { address, port, name: alias?.name, color: alias?.color, public: isPublicIp(address) }
    if (manual?.location) {
      node.location = manual.location
      node.via = aliasTarget(manual)
    } else if (node.public) {
      const result = locate(address)
      if (result) {
        const { latitude, longitude, en, ru } = result
        node.location = { latitude, longitude }
        node.city = { en, ru }
      }
    }
    return node
  }
}

export function callMapData(sip: Endpoints, streams: Endpoints[], proxies: string[], aliases: IpAlias[],
                            locate: (address: string) => GeoPlace | undefined, database: string | null): CallMapData {
  const resolve = mapNodeLookup(aliases, locate)
  const nodes: MapNode[] = []
  const index = new Map<string, number>()
  const routes: MapRoute[] = []
  function add(address: string | null, port: number | null) {
    if (!address || address === '0.0.0.0') return null
    const key = address + ':' + (port ?? '')
    const old = index.get(key)
    if (old !== undefined) return old
    const node = resolve(address, port)
    const i = nodes.push(node) - 1
    index.set(key, i)
    return i
  }
  function connect(kind: 'SIP' | 'RTP', row: Endpoints) {
    const from = add(row.source, row.sport), to = add(row.destination, row.dport)
    if (from != null || to != null) routes.push({ kind, from, to })
  }
  connect('SIP', sip)
  for (const stream of streams) connect('RTP', stream)
  for (const ip of new Set(proxies)) {
    const from = add(ip, null)
    if (from != null) routes.push({ kind: 'proxy', from, to: null })
  }
  return { nodes, routes, database }
}

export function pointKey(p: Coordinates) {
  return p.latitude + ',' + p.longitude
}
