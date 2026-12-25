import { restoreSavedCharts } from '../../shared/savedCharts.ts'
import { z } from 'zod'
import { chartIpGroups, chartSearch, cdrChartRequest, type ChartIpGroups } from '../../shared/cdrCharts.ts'
import { instant, periodHours, reportRange, sameName, sipClassFilter, subscriber, templateName,
  type ReportFilters } from '../../shared/cdrTemplates.ts'
import { chartView, type ChartPreferences } from './chart-preferences.ts'
import { seriesConfig, type ChartSeries } from './chart-series.ts'

export type ChartTemplate = { name: string, view: ChartPreferences, filters: ReportFilters & ChartIpGroups & { advanced?: z.infer<typeof chartSearch> }, series?: ChartSeries[] }
const template = z.strictObject({
  name: templateName,
  view: chartView,
  series: seriesConfig.optional(),
  filters: z.strictObject({
    ...chartIpGroups, advanced: chartSearch.optional(),
    number: subscriber, sip: sipClassFilter,
    period: z.union([
      z.strictObject({ hours: periodHours }),
      z.strictObject({ from: instant, to: instant }),
    ]),
  }),
}).refine(({ series, view }) => !series || series[0]?.metric === view.metric)
  .refine(({ filters: { period, ...filters }, view }) =>
  cdrChartRequest.safeParse({ ...reportRange(period), ...filters, step: view.step }).success)

export function chartTemplateSchema(masked: boolean) {
  return template.refine(({ filters, series }) =>
    !masked || !(filters.advanced || filters.number || filters.sourceGroup || filters.destinationGroup || series?.some(row => row.groups)))
}
export function chartTemplateKey(userId: string, masked: boolean) {
  return 'voipmonitor.charts.templates.v1.' + userId + (masked ? '.masked' : '')
}

export function readChartTemplates(raw:string|null,masked:boolean) {
  const allowed = chartTemplateSchema(masked)
  if (raw === null) return { items: [], invalid: 0 }
  let rows: unknown
  try { rows = JSON.parse(raw, restoreSavedCharts) } catch { rows = null }
  const items: ChartTemplate[] = []
  if (!Array.isArray(rows)) return { items, invalid: 1 }
  for (const row of rows) {
    const parsed = allowed.safeParse(row)
    if (parsed.success && !items.some(item => sameName(item.name, parsed.data.name))) items.push(parsed.data)
  }
  return { items, invalid: rows.length - items.length }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>
export function chartTemplates(userId: string, masked: boolean, storage: () => Store = () => localStorage) {
  const key = chartTemplateKey(userId, masked)
  const allowed = chartTemplateSchema(masked)
  function read() {
    if (!userId) throw new Error('Missing account')
    const raw = storage().getItem(key)
    return readChartTemplates(raw,masked)
  }
  function save(input: ChartTemplate) {
    if (!templateName.safeParse(input.name).success) return 'Введите название до 64 символов.'
    const parsed = allowed.safeParse(input)
    if (!parsed.success) return 'Проверьте фильтры и шаг графика. Допустимо до 180 интервалов.'
    // Read again before appending so a second tab cannot silently replace an existing name.
    const { items, invalid } = read()
    if (invalid) return 'Не удалось сохранить шаблон. В списке есть повреждённые записи.'
    if (items.some(item => sameName(item.name, parsed.data.name))) return 'Такое название уже есть.'
    items.push(parsed.data)
    storage().setItem(key, JSON.stringify(items))
    return items
  }
  return { read, save }
}
