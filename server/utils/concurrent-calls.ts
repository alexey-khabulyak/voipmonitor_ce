import { chartIntervals, type ChartScale } from './chart-intervals.ts'
import { sql, type Kysely, type SqlBool, type AliasableExpression } from 'kysely'
import type { Schema } from './db.ts'
import type { Visibility } from '../../shared/visibility.ts'
import type { chartRequest } from '../../shared/cdrCharts.ts'
import { visibilityCondition } from './visibility.ts'
import { sqlDate } from './filters.ts'

// Bound distinct event timestamps, not the number of overlapping legs.
const maxChanges = 500000

// Restrict both ends of the overlap, without filtering out calls started before the report.
// Use UTC DATETIME arithmetic independent of the database session's time zone.
export function concurrentQuery(db: Kysely<Schema>, filters: ReturnType<typeof chartRequest.parse>, scopes: Visibility[]) {
  const end = sqlDate(new Date(filters.to))
  let query = db.selectFrom('cdr').where(visibilityCondition(scopes))
    .where('calldate', '<', end)
    .where('callend', '>', sqlDate(new Date(filters.from)))
    .whereRef('callend', '>', 'calldate')
    .where('connect_duration', '>', 0)
    .where(sql<SqlBool>`timestampdiff(second, ${end}, cdr.callend) < cdr.connect_duration`)
    .where(eb => eb.or([eb('lastSIPresponseNum', 'is', null), eb('lastSIPresponseNum', '!=', 487)]))
  if (filters.number) {
    const value = '%' + filters.number + '%'
    query = query.where(eb => eb.or([eb('caller', 'like', value), eb('called', 'like', value)]))
  }
  if (filters.sip !== 'all') {
    const code = Number(filters.sip) * 100
    query = query.where('lastSIPresponseNum', '>=', code).where('lastSIPresponseNum', '<', code + 100)
  }
  return query.select(['calldate', 'callend', 'connect_duration'])
}

type Leg = Pick<Schema['cdr'], 'calldate' | 'callend' | 'connect_duration'>

// One row per distinct instant. Separate arrivals and departures retain full
// durations for Immediate ACD even when the net change at an instant is zero.
export function concurrentEvents(db: Kysely<Schema>, source: AliasableExpression<Leg>, start: number, end: number) {
  const origin = sqlDate(new Date(start))
  const finish = sql`floor(timestampdiff(microsecond, ${origin}, leg.callend) / 1000)`
  const begin = sql`floor(timestampdiff(microsecond, ${origin}, leg.calldate) / 1000)`
  const bounds = db.selectFrom(source.as('leg')).select([
    sql<number>`greatest(0, ${begin}, ${finish} - cast(leg.connect_duration as signed) * 1000)`.as('lo'),
    sql<number>`least(${end-start}, ${finish})`.as('hi'), 'leg.connect_duration as talk',
  ])
  return db.selectFrom(bounds.as('span'))
    .crossJoin(sql<{arrival:number}>`(select 1 as arrival union all select 0)`.as('edge'))
    .whereRef('lo', '<', 'hi')
    .select([
      sql<number>`case when arrival = 1 then lo else hi end`.as('atMs'),
      sql<number>`sum(arrival)`.as('starts'),
      sql<number>`sum(1-arrival)`.as('ends'),
      sql<number>`sum(arrival * talk)`.as('added'),
      sql<number>`sum((1-arrival) * talk)`.as('removed'),
    ]).groupBy('atMs').limit(maxChanges + 1)
}

type Change = Awaited<ReturnType<ReturnType<typeof concurrentEvents>['execute']>>[number]
export async function concurrentReport(start: number, end: number, step: ChartScale, rows: AsyncIterable<Change> | Iterable<Change>) {
  const intervals = chartIntervals(start, end, step)
  const length = intervals.length + 1
  // An answer at a boundary belongs to the new slot. A hangup at that
  // instant removes the leg before that slot's Immediate ACD is calculated.
  function bucket(ms: number, ending: boolean) {
    if (typeof step === 'number') return (ending ? Math.ceil : Math.floor)(ms / (step * 1000))
    let lo = 0, hi = intervals.length
    const time = start + ms
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const before = ending ? intervals[mid]!.from < time : intervals[mid]!.to <= time
      if (before) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const counts = new Float64Array(length), durations = new Float64Array(length)
  const changes = new Map<number, number>()
  let legs = 0
  for await (const row of rows) {
    const ms = Number(row.atMs)
    const first = bucket(ms, false)
    const after = bucket(ms, true)
    counts[first]! += Number(row.starts)
    counts[after]! -= Number(row.ends)
    durations[first]! += Number(row.added)
    durations[after]! -= Number(row.removed)
    legs += Number(row.starts)
    changes.set(start + ms, Number(row.starts) - Number(row.ends))
    if (changes.size > maxChanges) return null
  }

  const times = [...changes.keys()].sort((a, b) => a - b)
  let index = 0, active = 0, area = 0
  let peak = 0, peakAt: number | null = null, minimum = Infinity
  const points = []
  let count = 0, duration = 0
  for (const {from,to} of intervals) {
    let low = Infinity, high = 0, first: number | null = null, sum = 0
    for (let time = from; time < to;) {
      if (times[index] === time) {
        active += changes.get(time)!
        index++
      }
      const next = Math.min(to, times[index] ?? end)
      low = Math.min(low, active)
      if (active > high) { high = active; first = time }
      sum += (next - time) * active
      time = next
    }
    count += counts[points.length]!
    duration += durations[points.length]!
    points.push({ from, to, immediate: count ? duration / count : null, minimum: low, average: sum / (to - from), peak: high, peakAt: first })
    area += sum
    minimum = Math.min(minimum, low)
    if (high > peak) { peak = high; peakAt = first }
  }
  return { legs, minimum, average: area / (end - start), peak, peakAt, points, step: typeof step === 'number' ? step : 86400 }
}
