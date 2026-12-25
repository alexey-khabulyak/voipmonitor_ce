import { restoreSavedCharts } from './savedCharts.ts'
import { seriesConfig } from '../app/lib/chart-series.ts'
import { z } from 'zod'
import { instant, periodHours } from './cdrTemplates.ts'

export const dashboardKey = 'voipmonitor.dashboard.v1'
export const widgets = ['summary', 'traffic', 'sip', 'quality', 'sources', 'timing', 'destinations', 'chart', 'grid', 'register'] as const
export type Widget = typeof widgets[number]
export const widgetNames = {
  register: 'SIP-регистрации', grid: 'Таблица CDR', chart: 'График CDR', summary: 'Сводка CDR', traffic: 'Динамика звонков', sip: 'Ответы SIP', quality: 'Качество RTP',
  sources: 'Источники RTP', timing: 'Перцентили, с', destinations: 'Получатели RTP',
} satisfies Record<Widget, string>
export const trafficMetrics = ['calls', 'answered', 'asr', 'acd', 'pdd'] as const
export const dashboardRange = z.strictObject({ from: instant, to: instant })
  .refine(({ from, to }) => from < to && Date.parse(to) - Date.parse(from) <= 31 * 86400000)

export const gridGroups = ['summaryIpA', 'summaryIpB', 'summarySip'] as const
export const gridMetrics = ['calls', 'answered', 'acd', 'pdd', 'mosA', 'mosB', 'lossA', 'lossB', 'delayA', 'delayB'] as const
export const gridConfig = z.strictObject({
  group: z.enum(gridGroups), columns: z.array(z.enum(gridMetrics)).min(1).max(gridMetrics.length),
  sort: z.enum(gridMetrics), descending: z.boolean(),
}).refine(v => v.columns.includes(v.sort) && new Set(v.columns).size === v.columns.length)
export type GridConfig = z.infer<typeof gridConfig>
export const initialGrid = (): GridConfig => ({ group: 'summaryIpA', columns: ['calls', 'answered', 'acd'], sort: 'calls', descending: true })

const position = z.strictObject({
  column: z.int().min(1).max(10), row: z.int().min(1).max(240),
  width: z.int().min(3).max(12), height: z.int().min(4).max(40),
}).refine(box => box.column + box.width <= 13)
export const layout = z.strictObject({
  items: z.array(z.strictObject({ id: z.enum(widgets), wide: z.boolean(), states: z.array(z.int().min(1).max(6)).min(1).max(6).refine(a => new Set(a).size === a.length).optional(), grid: gridConfig.optional(), series: seriesConfig.optional(), box: position.optional(), locked: z.boolean().optional() })).max(widgets.length)
    .refine(items => new Set(items.map(item => item.id)).size === items.length),
  period: z.union([z.strictObject({ hours: periodHours }), dashboardRange]),
  refresh: z.literal([0, 60, 300]),
  metric: z.enum(trafficMetrics),
})
export function canPublishDashboard(user: { grants: string[], restricted?: boolean, numberMask?: unknown }) {
  return !user.restricted && !user.numberMask && user.grants.includes('users') && user.grants.includes('groups')
}
export type Dashboard = z.infer<typeof layout>
export type DashboardRange = z.infer<typeof dashboardRange>

export function defaultDashboard(): Dashboard {
  return { items: widgets.slice(0, 6).map(id => ({ id, wide: false })),
    period: { hours: 24 }, refresh: 0, metric: 'calls' }
}

export function readDashboard(raw: string | null): Dashboard {
  if (raw && raw.length < 65536) {
    try {
      const result = layout.safeParse(JSON.parse(raw, restoreSavedCharts))
      if (result.success) return result.data
    } catch { /* Invalid local settings fall back to the default layout. */ }
  }
  return defaultDashboard()
}

export function dashboardWindow(period: Dashboard['period'], now: number): DashboardRange {
  if ('from' in period) return { ...period }
  const end = (Math.floor(now / 1000) + 1) * 1000
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  return { from: iso(end - period.hours * 3600000), to: iso(end) }
}

type Panel = Dashboard['items'][number]
export function placePanel(items: Panel[], item: Panel, next: z.infer<typeof position>) {
  if (item.locked || !position.safeParse(next).success) return false
  if (items.some(other => other !== item && other.box &&
    next.column < other.box.column + other.box.width && other.box.column < next.column + next.width &&
    next.row < other.box.row + other.box.height && other.box.row < next.row + next.height)) return false
  item.box = next
  item.wide = next.width === 12
  return true
}

export function moveWidget(items: Dashboard['items'], id: Widget, target: number) {
  const index = items.findIndex(item => item.id === id)
  if (index < 0 || target < 0 || target >= items.length || index === target) return
  if (items[index]?.locked || items[target]?.locked) return
  if (items[index]!.box || items[target]!.box) {
    const current = items[index]!
    const peer = items[target]!
    const box = peer.box
    peer.box = current.box
    current.box = box
  }
  const [item] = items.splice(index, 1)
  items.splice(target, 0, item!)
}
