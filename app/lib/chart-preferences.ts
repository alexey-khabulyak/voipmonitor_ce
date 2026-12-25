import { codecName } from '../../shared/cdr.ts'
import { z } from 'zod'
import { chartLimit, chartSteps } from '../../shared/cdrCharts.ts'

export const metricNames = { calls: 'Попытки', cps: 'CPS', immediate: 'ACD Immediate, с',
  minimum: 'Одновременные · мин.', peak: 'Одновременные · макс.', average: 'Одновременные · сред.', answered: 'Отвечено', asr: 'ASR, %', acd: 'ACD, с',
  Delay: 'Задержка RTP, мс', Rtt: 'RTCP RTT, мс', RtcpJitter: 'Джиттер RTCP, мс', pdd: 'PDD, с', streams: 'Потоки RTP', Mos: 'MOS', Loss: 'Потери, %', Jitter: 'Джиттер, мс' }

export const chartMetric = z.enum(Object.keys(metricNames) as (keyof typeof metricNames)[])
// Numeric metrics are SIP response codes. The code identifies the series in views and templates.
export const sipMetric = z.int().min(100).max(699)
const codecMetric = z.string().regex(/^codec:(0|[1-9]\d{0,9})$/)
  .refine(v => Number(v.slice(6)) <= 2147483647).transform(v => v as `codec:${number}`)
export const seriesMetric = z.union([chartMetric, sipMetric, codecMetric])
export function isCodec(value: z.infer<typeof seriesMetric>): value is `codec:${number}` {
  return typeof value === 'string' && value.startsWith('codec:')
}
export function metricLabel(metric: z.infer<typeof seriesMetric>, t: (key: string) => string) {
  if (isCodec(metric)) return codecName(Number(metric.slice(6)))
  return typeof metric === 'number' ? 'SIP ' + metric : t(metricNames[metric])
}
export const chartView = z.strictObject({
  metric: seriesMetric,
  step: z.literal([0, ...chartSteps]),
  rtpA: z.boolean(),
  rtpB: z.boolean(),
}).refine(view => view.rtpA || view.rtpB)
export type ChartPreferences = z.infer<typeof chartView>
export const defaultChartView: Readonly<ChartPreferences> = {
  metric: 'calls', step: 0, rtpA: true, rtpB: true,
}

type BrowserStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export function chartPreferences(userId: string | undefined, storage: () => BrowserStorage = () => localStorage) {
  // A bootstrap session has no account ID. Never create a shared fallback key.
  const key = userId ? 'voipmonitor.charts.v1.' + userId : null
  return {
    read(): ChartPreferences {
      if (key) {
        const raw = storage().getItem(key)
        if (raw) {
          try {
            const saved = JSON.parse(raw)
            if (saved?.metric === 'license') saved.metric = defaultChartView.metric
            const parsed = chartView.safeParse(saved)
            if (parsed.success) return parsed.data
          } catch { /* Corrupt browser settings should not prevent the initial request. */ }
        }
      }
      return { ...defaultChartView }
    },
    write({ metric, step, rtpA, rtpB }: ChartPreferences) {
      if (!key) return
      const value = chartView.parse({ metric, step, rtpA, rtpB })
      if (isDefaultChartView(value)) storage().removeItem(key)
      else storage().setItem(key, JSON.stringify(value))
    },
  }
}

export function isDefaultChartView(view: ChartPreferences) {
  return view.metric === defaultChartView.metric && view.step === defaultChartView.step && view.rtpA && view.rtpB
}

// A saved one-minute step may fit a previous search but not the initial 24 hours.
// Keep explicit edits subject to the normal validation instead of silently changing them.
export function chartRequestStep(from: string, to: string, selected: number, saved: number) {
  if (!selected || selected !== saved) return selected
  return Date.parse(to) - Date.parse(from) > chartLimit * selected * 1000 ? 0 : selected
}
