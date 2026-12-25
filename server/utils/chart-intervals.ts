import { sql, type RawBuilder } from 'kysely'
import { wallTime } from '../../shared/wallTime.ts'
import { sqlDate } from './filters.ts'

type Interval = { from: number, to: number }
export type ChartScale = number | Interval[]

// Use the next change of civil date, including skipped or repeated midnight.
// Keep UTC bounds in whole seconds, just like the CDR journal.
function nextDate(start: number, zone: string) {
  const local = wallTime(start, zone)
  const day = local.slice(0, 10)
  const same = (ms: number) => wallTime(ms, zone).slice(0, 10) === day
  let hi = start + Date.parse(day + 'T00:00:00Z') + 86400000 - Date.parse(local + 'Z')
  if (!same(hi) && same(hi - 1000)) return hi
  let lo = start
  if (same(hi)) { lo = hi; hi += 86400000 }
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000
    if (same(mid)) lo = mid
    else hi = mid
  }
  return hi
}

export function chartScale(start: number, end: number, step: number, zone?: string): ChartScale {
  // Requests without a zone retain elapsed-time intervals.
  if (step !== 86400 || !zone) return step
  const days: Interval[] = []
  for (let from = start; from < end;) {
    const to = Math.min(end, nextDate(from, zone))
    days.push({ from, to })
    from = to
  }
  return days
}

export function chartIntervals(start: number, end: number, scale: ChartScale) {
  if (typeof scale !== 'number') return scale
  return Array.from({ length: Math.ceil((end-start)/(scale*1000)) }, (_, i) => ({
    from: start + i*scale*1000, to: Math.min(end, start + (i+1)*scale*1000),
  }))
}

// Never depend on MySQL time zone tables. Compare UTC DATETIMEs with the
// very same boundaries that the browser uses for drill-down.
export function intervalSlot(stamp: RawBuilder<unknown>, start: number, scale: ChartScale) {
  if (typeof scale === 'number')
    return sql<number>`floor(timestampdiff(second, ${sqlDate(new Date(start))}, ${stamp}) / ${scale})`
  if (scale.length < 2) return sql<number>`0`
  const cases = scale.slice(1).map(({from},i) => sql`when ${stamp} < ${sqlDate(new Date(from))} then ${i}`)
  return sql<number>`case ${sql.join(cases, sql` `)} else ${scale.length-1} end`
}
