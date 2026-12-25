import { z } from 'zod'
import { instant, subscriber, sipClassFilter } from './cdrTemplates.ts'
import { metrics, type RtpSide } from './rtp.ts'
import { searchFields, advancedSearch, type CdrSearch } from './cdrSearch.ts'

export const chartSteps = [60, 300, 900, 3600, 21600, 86400] as const
export const chartLimit = 180
export function chartStep(from: string, to: string, requested: number) {
  const seconds = (Date.parse(to) - Date.parse(from)) / 1000
  return requested || chartSteps.find(step => seconds <= step * 72) || 86400
}

// A local directory group or a GUI codebook group, as in the CDR filter.
export const chartIpGroups = {
  sourceGroup: searchFields.shape.sourceGroup, destinationGroup: searchFields.shape.destinationGroup,
}
export type ChartIpGroups = Partial<Record<keyof typeof chartIpGroups, string>>
export const chartSeriesLimit = 9
export const seriesGroups = z.strictObject({ ...chartIpGroups, headerRule: searchFields.shape.headerRule })
  .refine(v => !!(v.sourceGroup || v.destinationGroup || v.headerRule))
export type SeriesFilter = z.infer<typeof seriesGroups>
export function groupKey(groups?: SeriesFilter) {
  return groups ? (groups.sourceGroup ?? '') + ':' + (groups.destinationGroup ?? '') + (groups.headerRule ? ':' + groups.headerRule : '') : ''
}

export const chartZone = z.string().min(1).max(64).transform((name,ctx) => {
  try { return new Intl.DateTimeFormat('en',{timeZone:name}).resolvedOptions().timeZone }
  catch { ctx.addIssue({code:'custom',message:'Invalid timezone'}); return z.NEVER }
})

export const chartRequest = z.strictObject({
  zone: chartZone.optional(),
  from: instant, to: instant, step: z.literal([0, ...chartSteps]).default(0),
  number: subscriber.default(''), sip: sipClassFilter.default('all'),
}).refine(({ from, to, step }) => {
  const seconds = (Date.parse(to) - Date.parse(from)) / 1000
  return seconds > 0 && seconds <= 31 * 86400 && seconds <= chartLimit * chartStep(from, to, step)
})

// Concurrent Calls shares the time controls, but does not support CDR directory filters.
// Preserve display units until journalFilters scales them for SQL.
export const chartSearch = z.custom<Omit<CdrSearch, 'dtmfSequence' | 'sourceGroup' | 'destinationGroup'>>(input => {
  const valid = advancedSearch.safeParse(input)
  return valid.success && Object.keys(input as object).every(k =>
    Object.hasOwn(valid.data, k) && !['dtmfSequence', 'sourceGroup', 'destinationGroup'].includes(k))
})
export function journalSelection<T extends { advanced?: CdrSearch }>(filters: T) {
  const { advanced, ...base } = filters
  return { ...base, ...advanced }
}
export const cdrChartRequest = chartRequest.safeExtend({
  ...chartIpGroups, advanced: chartSearch.optional(),
  overlap: z.literal(true).optional(),
  comparisons: z.array(seriesGroups).min(1).max(chartSeriesLimit)
    .refine(items => new Set(items.map(groupKey)).size === items.length).optional(),
})

export const qualityKeys = ['Mos', 'Loss', 'Jitter'] as const
export type Quality = typeof qualityKeys[number]

// Inclusive boundaries in the sensor's integer units, matching CDR search.
const thresholds = {
  Mos: [10, 25, 30, 35, 40, 45],
  Loss: [0, 1, 100, 500, 1000, 3000, 5000],
  Jitter: [0, 10, 50, 100, 200, 300, 500],
}
export function qualityRanges(key: Quality) {
  const scale = 10 ** metrics[key].decimals
  return thresholds[key].map((start, index, list) => {
    const next = list[index + 1]
    const end = next == null ? Math.round(metrics[key].max * scale) : next - 1
    return { start, end, min: start / scale, max: end / scale }
  })
}
export function rangeConditions(side: RtpSide, key: Quality, index: number): CdrSearch {
  const range = qualityRanges(key)[index]!
  return { [side + key + 'Min']: String(range.min), [side + key + 'Max']: String(range.max) }
}
