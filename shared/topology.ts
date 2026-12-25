import { seriesConfig } from '../app/lib/chart-series.ts'
import { z } from 'zod'
import { templateName } from './cdrTemplates.ts'

const key = z.int().positive()
export const position = z.strictObject({ x: z.int().min(0).max(1450), y: z.int().min(0).max(950) })
export const topology = z.strictObject({
  chart: position.extend({ series: seriesConfig.optional() }).optional(),
  nodes: z.array(position.extend({
    id: key, name: templateName, icon: z.enum(['phone', 'server', 'gateway', 'cloud']),
  })).max(150),
  links: z.array(z.strictObject({ a: key, b: key })).max(400),
}).refine(({ nodes, links }) => {
  const keys = new Set(nodes.map(n => n.id))
  return keys.size === nodes.length && links.every(l => l.a !== l.b && keys.has(l.a) && keys.has(l.b))
})
export type Topology = z.infer<typeof topology>
export type Device = Topology['nodes'][number]
export function removeDevice(map: Topology, id: number) {
  map.links = map.links.filter(l => l.a !== id && l.b !== id)
  map.nodes = map.nodes.filter(n => n.id !== id)
}
export function geometry({ nodes, links }: Topology) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const offsets = new Map<string, number>()
  return links.map(({ a, b }) => {
    const key = Math.min(a,b) + ':' + Math.max(a,b)
    const n = offsets.get(key) ?? 0
    offsets.set(key, n + 1)
    const from = byId.get(Math.min(a,b))!, to = byId.get(Math.max(a,b))!
    const dx = to.x - from.x, dy = to.y - from.y
    const scale = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 40 / Math.max(1, Math.hypot(dx, dy))
    const x = from.x + 69, y = from.y + 24
    return 'M' + x + ',' + y + ' q' + (dx/2 - dy*scale) + ',' + (dy/2 + dx*scale) + ' ' + dx + ',' + dy
  })
}
