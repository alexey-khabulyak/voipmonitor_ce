import { z } from 'zod'
import type { MapNode, CallMapData } from './callMap.ts'
import type { RtpSide } from './rtp.ts'
import { instant, subscriber, sipClassFilter } from './cdrTemplates.ts'
import { defaultQuery, viewFragment } from './cdrLinks.ts'
import type { CdrSearch } from './cdrSearch.ts'

export const networkFilters = z.strictObject({
  from: instant, to: instant, ports: z.boolean().default(false),
  number: subscriber.default(''), sip: sipClassFilter.default('all'),
}).refine(v => v.from < v.to && Date.parse(v.to) - Date.parse(v.from) <= 31 * 86400000)

export type NetworkFilters = z.infer<typeof networkFilters>
export type NetworkLink = { from: number, to: number, calls: number } & (
  { kind: 'SIP', answered: number, seconds: number } |
  { kind: 'RTP', side: RtpSide | null, streams: number, received: number, lost: number | null }
)
export type NetworkMap = {
  nodes: MapNode[], links: NetworkLink[], database: string | null, filters: NetworkFilters,
  missing: { SIP: number, RTP: number }
}

export function endpointLabel(node: MapNode) {
  return node.address + (node.port ? ':' + node.port : '')
}

export function mapJournalLink(data: NetworkMap, link: NetworkLink) {
  const a = data.nodes[link.from]!, b = data.nodes[link.to]!
  const { ports, ...filters } = data.filters
  let terms: CdrSearch
  if (link.kind === 'SIP') {
    terms = { sourceIp: a.address, destinationIp: b.address }
    if (ports) Object.assign(terms, { sourcePort: String(a.port), destinationPort: String(b.port) })
  } else {
    if (!link.side) return
    const prefix = link.side
    terms = { [prefix + 'SrcIp']: a.address, [prefix + 'DstIp']: b.address }
    if (ports) Object.assign(terms, { [prefix + 'SrcPort']: String(a.port), [prefix + 'DstPort']: String(b.port) })
  }
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...filters, ...terms }, [])
}

// Leaflet consumes local node indexes. Never render unrelated addresses when the page changes.
export function networkPage(data: NetworkMap, links: NetworkLink[]): CallMapData {
  const ids = [...new Set(links.flatMap(link => [link.from, link.to]))]
  return {
    database: data.database, nodes: ids.map(id => data.nodes[id]!),
    routes: links.map(link => ({ kind: link.kind, from: ids.indexOf(link.from), to: ids.indexOf(link.to) })),
  }
}
