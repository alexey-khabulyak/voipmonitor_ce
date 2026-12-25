import { sql } from 'kysely'
import type { callSource } from './cdr-query.ts'
import { rtpDirection } from './rtp-query.ts'
import { mapNodeLookup, type GeoPlace, type MapNode } from '../../shared/callMap.ts'
import type { IpAlias } from '../../shared/ipAliases.ts'
import type { NetworkLink, NetworkFilters, NetworkMap } from '../../shared/networkMap.ts'

type Calls = ReturnType<typeof callSource>
const linkLimit = 20000

// Signalling counts must not be multiplied by the number of media streams.
export function networkSip(calls: Calls, ports: boolean) {
  return calls.select([
    'cdr.sipcallerip as src', 'cdr.sipcalledip as dst',
    (ports ? sql<number | null>`cdr.sipcallerport` : sql<null>`null`).as('sourcePort'),
    (ports ? sql<number | null>`cdr.sipcalledport` : sql<null>`null`).as('destinationPort'),
    sql<number>`count(*)`.as('calls'),
    sql<number>`count(cdr.connect_duration)`.as('answered'),
    sql<number>`coalesce(sum(cdr.connect_duration), 0)`.as('seconds'),
  ]).groupBy(['cdr.sipcallerip', 'cdr.sipcalledip', 'sourcePort', 'destinationPort']).limit(linkLimit + 1)
}

export function networkRtp(calls: Calls, ports: boolean) {
  return calls.innerJoin('cdr_rtp as r', join => join.onRef('r.cdr_ID', '=', 'cdr.ID')
    .onRef('r.calldate', '=', 'cdr.calldate'))
    .where('r.received', '>', 0)
    .select(['r.saddr as src', 'r.daddr as dst',
      (ports ? sql<number | null>`r.sport` : sql<null>`null`).as('sourcePort'),
      (ports ? sql<number | null>`r.dport` : sql<null>`null`).as('destinationPort'),
      sql<number | null>`case when ${rtpDirection} in (4,8) then ${rtpDirection} end`.as('direction'),
      sql<number>`count(distinct concat(cdr.calldate, '/', cdr.ID))`.as('calls'),
      sql<number>`count(*)`.as('streams'), sql<number>`sum(r.received)`.as('received'),
      sql<number | null>`case when count(r.loss) = count(*) then sum(r.loss) end`.as('lost')])
    .groupBy(['r.saddr', 'r.daddr', 'sourcePort', 'destinationPort', 'direction'])
}

type Sip = Awaited<ReturnType<ReturnType<typeof networkSip>['execute']>>[number]
type Rtp = Awaited<ReturnType<ReturnType<typeof networkRtp>['execute']>>[number]

export async function networkMapData(filters: NetworkFilters, sip: Sip[], streams: AsyncIterable<Rtp> | Iterable<Rtp>,
  aliases: IpAlias[], locate: (ip: string) => GeoPlace | undefined, database: string | null): Promise<NetworkMap | null> {
  if (sip.length > linkLimit) return null
  const nodes: MapNode[] = []
  const links: NetworkLink[] = []
  const missing = { SIP: 0, RTP: 0 }
  const indexes = new Map<string, number>()
  const places = new Map<string, GeoPlace | undefined>()
  const nodeLookup = mapNodeLookup(aliases, address => {
    if (!places.has(address)) places.set(address, locate(address))
    return places.get(address)
  })
  function node(ip: number, port: number | null) {
    const key = ip + ':' + (filters.ports ? port : '')
    const index = indexes.get(key)
    if (index != null) return index
    const address = [24,16,8,0].map(shift => (ip >>> shift) & 255).join('.')
    const id = nodes.push(nodeLookup(address, filters.ports ? port : null)) - 1
    indexes.set(key, id)
    return id
  }
  function pair(row: Sip | Rtp) {
    if (!row.src || !row.dst || (filters.ports && (!row.sourcePort || !row.destinationPort))) return
    return { from: node(row.src, row.sourcePort), to: node(row.dst, row.destinationPort) }
  }
  for (const row of sip) {
    const endpoints = pair(row)
    if (!endpoints) { missing.SIP += Number(row.calls); continue }
    links.push({ ...endpoints, kind: 'SIP', calls: Number(row.calls), answered: Number(row.answered),
      seconds: Number(row.seconds) })
  }
  for await (const row of streams) {
    const endpoints = pair(row)
    if (!endpoints) { missing.RTP += Number(row.streams); continue }
    const side = Number(row.direction) === 4 ? 'rtpA' : Number(row.direction) === 8 ? 'rtpB' : null
    if (links.length >= linkLimit) return null
    links.push({ ...endpoints, kind: 'RTP', side, calls: Number(row.calls), streams: Number(row.streams),
      received: Number(row.received), lost: row.lost == null ? null : Number(row.lost) })
  }
  return { nodes, links, missing, filters, database }
}
