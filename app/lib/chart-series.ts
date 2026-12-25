import { z } from 'zod'
import { directions, rtpSides, type RtpSide } from '../../shared/rtp.ts'
import { templateName } from '../../shared/cdrTemplates.ts'
import { chartSeriesLimit, groupKey, seriesGroups, type SeriesFilter } from '../../shared/cdrCharts.ts'
import { isCodec, chartMetric, metricLabel, seriesMetric, type ChartPreferences } from './chart-preferences.ts'

export const chartType = z.enum(['bar', 'line', 'area'])
const hexColour = z.string().regex(/^#[0-9a-f]{6}$/i)
function lineFields(field: z.ZodString) {
  return z.strictObject({ value: field.optional(), rtpA: field.optional(), rtpB: field.optional() })
}
const row = z.strictObject({
  metric: seriesMetric, axis: z.enum(['left', 'right']), type: chartType.optional(),
  primary: z.boolean().optional(),
  markers: z.boolean().optional(),
  smooth: z.boolean().optional(),
  fill: z.boolean().optional(),
  colours: lineFields(hexColour).optional(),
  names: lineFields(templateName).optional(),
  groups: seriesGroups.optional(),
}).refine(row => !row.smooth || row.type === 'line' || row.type === 'area')
  .refine(row => row.fill === undefined || row.type === 'line')
  .refine(({ metric, colours, names }) => [colours, names].every(fields => {
    if (!fields) return true
    const directional = !!(fields.rtpA || fields.rtpB)
    return isRtpMetric(metric) ? directional && !fields.value : !directional && !!fields.value
  }))
export const seriesLimit = chartSeriesLimit
export function seriesKey(item: { metric: Metric, groups?: SeriesFilter }) {
  const metric = typeof item.metric === 'number' ? 'sip-' + item.metric : item.metric
  return item.groups ? metric + '@' + groupKey(item.groups) : metric
}
export function comparisonGroups(rows: ChartSeries[]) {
  const unique = new Map<string, SeriesFilter>()
  for (const { groups } of rows) if (groups) unique.set(groupKey(groups), groups)
  return unique.size ? [...unique.values()] : undefined
}
export const seriesConfig = z.array(row).min(1).max(seriesLimit)
  .refine(([first, ...others]) => !first || others.length > 0 ||
    (!first.primary && first.axis === 'left' && !!(first.type || first.colours || first.names || first.markers || first.groups)))
  .refine(rows => {
    const axes = rows.filter(row => row.primary).map(row => row.axis)
    return new Set(axes).size === axes.length
  })
  .refine(rows => new Set(rows.map(seriesKey)).size === rows.length)
export type ChartSeries = z.infer<typeof row>
export type PlotSeries = {
  id: string, side?: RtpSide, axis: ChartSeries['axis'], type: z.infer<typeof chartType>,
  primary?: boolean, filled?: boolean,
  colour: string, name?: string, markers?: boolean, smooth?: boolean, values: (number | null)[],
}
type Metric = z.infer<typeof seriesMetric>
type RtpMetric = 'Rtt' | 'RtcpJitter' | 'Delay' | 'Mos' | 'Loss' | 'Jitter' | 'streams'
type Point = Record<Exclude<z.infer<typeof chartMetric>, RtpMetric>, number | null> &
  Record<RtpSide, Record<RtpMetric, number | null>> & { responses?: Record<number, number>, codecs?: Record<number, number> }

export function isRtpMetric(metric: Metric): metric is RtpMetric {
  return metric === 'Rtt' || metric === 'RtcpJitter' || metric === 'Delay' || metric === 'Mos' || metric === 'Loss' || metric === 'Jitter' || metric === 'streams'
}

const units: Partial<Record<Metric, string>> = { asr: '%', acd: 'с', immediate: 'с', pdd: 'с', Loss: '%', Jitter: 'мс', Rtt: 'мс', RtcpJitter: 'мс', Delay: 'мс' }
export function seriesLabel(line: { metric: Metric, side?: RtpSide, name?: string }, t: (key: string) => string) {
  const title = line.name ?? metricLabel(line.metric, t)
  const unit = units[line.metric]
  const code = line.name && typeof line.metric === 'number' ? ' · SIP ' + line.metric : ''
  const suffix = code + (line.name && unit ? ', ' + t(unit) : '') + (line.side ? ' ' + directions[line.side] : '')
  return { title, suffix, label: title + suffix }
}

// Keep each colour tied to a metric and direction, including when a neighbour is hidden.
const palette = {
  immediate: '#67368b', minimum: '#918133', peak: '#b13046', average: '#0c7561',
  calls: '#2869bb', cps: '#1e8299', answered: '#078568', asr: '#9a52be', acd: '#c36717', pdd: '#bf3768',
  streams: { rtpA: '#506081', rtpB: '#9f8726' },
  Delay: { rtpA: '#6756ab', rtpB: '#ae5f28' },
  Rtt: { rtpA: '#8659a0', rtpB: '#af4c83' },
  RtcpJitter: { rtpA: '#205884', rtpB: '#9e6610' },
  Mos: { rtpA: '#5d4bd0', rtpB: '#0096ab' },
  Loss: { rtpA: '#c63e2e', rtpB: '#ea9545' },
  Jitter: { rtpA: '#638b31', rtpB: '#a44a91' },
}

const sipColours = ['#086f88', '#cb413b', '#8054a6', '#328246', '#c57300', '#344798', '#a42e73', '#655238', '#4b657e']
const reverseColours = ['#338890', '#425cb4', '#ba5c25', '#b52c66', '#457d7c', '#9d4c37', '#1d7383', '#585d9d', '#a84b35']
export function chartLines(rows: ChartSeries[], view: Pick<ChartPreferences, RtpSide>, common: Point[],
                           series: Record<string, Point[]> = {}) {
  const lines: (PlotSeries & { metric: Metric, groups?: SeriesFilter })[] = []
  let extraIndex = 0
  const seen = new Set<Metric>()
  for (const row of rows) {
    const { metric, axis, primary, type = 'bar', colours, names, markers = false, smooth = false, fill, groups } = row
    const id = seriesKey(row)
    const points = groups ? series[groupKey(groups)] ?? [] : common
    const extra = typeof metric === 'number' || isCodec(metric) || seen.has(metric) ? extraIndex++ : undefined
    seen.add(metric)
    const style = { metric, groups, axis, primary, type, markers, smooth, filled: type === 'area' || !!fill }
    if (isCodec(metric)) {
      const code = Number(metric.slice(6))
      lines.push({ ...style, id, colour: colours?.value ?? sipColours[extra!]!,
        name: names?.value, values: points.map(p => p.codecs?.[code] ?? 0) })
    } else if (typeof metric === 'number') {
      const colour = sipColours[extra!]!
      lines.push({ ...style, id, colour: colours?.value ?? colour,
        name: names?.value, values: points.map(p => p.responses?.[metric] ?? 0) })
    } else if (isRtpMetric(metric)) {
      for (const side of rtpSides) {
        if (!view[side]) continue
        const fallback = extra != null ? (side === 'rtpA' ? sipColours[extra]! : reverseColours[extra]!) :
          rows.length > 1 ? palette[metric][side] : side === 'rtpA' ? '#3576ca' : '#0e9076'
        lines.push({ ...style, side, id: id + '-' + side, colour: colours?.[side] ?? fallback,
          name: names?.[side], values: points.map(p => p[side][metric]) })
      }
    } else {
      const colour = extra != null ? sipColours[extra]! : rows.length > 1 ? palette[metric] : '#3576ca'
      lines.push({ ...style, id, colour: colours?.value ?? colour,
        name: names?.value, values: points.map(p => p[metric]) })
    }
  }
  return lines
}

// Equal-width intervals allow a monotone Hermite curve using the harmonic mean
// of the two slopes. At a peak or plateau the tangent must be horizontal.
function tangent(y: (number | null)[], i: number) {
  const before = y[i - 1], current = y[i]!, after = y[i + 1]
  if (before == null) return after == null ? 0 : after - current
  if (after == null) return current - before
  const left = current - before, right = after - current
  return left * right > 0 ? 2 * left * right / (left + right) : 0
}

// SVG spans one unit per interval. Close each uninterrupted run separately at the baseline.
export function chartPaths(values: (number | null)[], maximum: number, { markers, smooth }: Pick<PlotSeries, 'markers' | 'smooth'> = {}) {
  const y = values.map(value => value == null ? null : 100 - value / maximum * 100)
  let stroke = '', fill = '', dots = ''
  for (let i = 0; i < values.length;) {
    if (values[i] == null) { i++; continue }
    const start = i
    let path = ''
    while (i < values.length && values[i] != null) {
      const x = i + 0.5
      const position = x + ' ' + y[i]
      if (i === start) path += 'M' + position
      else if (smooth && (i > start + 1 || y[i + 1] != null)) {
        const first = y[i - 1]! + tangent(y, i - 1) / 3
        const second = y[i]! - tangent(y, i) / 3
        path += `C${x - 1 + 1 / 3} ${first} ${x - 1 / 3} ${second} ${position}`
      } else path += 'L' + position
      if (markers) dots += 'M' + position + 'h0'
      i++
    }
    if (i - start === 1) {
      // Without a connecting segment, a single measurement still needs a visible point.
      if (!markers) dots += path + 'h0'
    } else {
      stroke += path
      fill += path + 'V100H' + (start + 0.5) + 'Z'
    }
  }
  return { stroke, fill, dots }
}

export function axisMaximum(visible: ReturnType<typeof chartLines>, axis: ChartSeries['axis']) {
  const lines = visible.filter(line => line.axis === axis)
  if (!lines.length) return undefined
  const primary = lines.filter(line => line.primary && line.values.some(n => n != null))
  const scale = primary.length ? primary : lines
  if (scale.every(line => line.metric === 'Mos')) return 5
  const max = Math.max(0, ...scale.flatMap(line => line.values.map(n => n ?? 0)))
  if (!max) return 1
  const factor = 10 ** Math.floor(Math.log10(max))
  return Math.ceil(max / factor * 2) * factor / 2
}
