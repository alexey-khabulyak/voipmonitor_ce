import { sensorMs } from './sensor-clock.ts'
import { strictestMask, type Visibility } from '../../shared/visibility.ts'
import { subscriberColumn } from './cdr-mask.ts'
import { visibilityCondition } from './visibility.ts'
import { wallTime } from '../../shared/wallTime.ts'
import { sqlDate } from './filters.ts'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import { z } from 'zod'

const historyScope = z.strictObject({
  date: z.string().optional(), // The route validates the composite CDR key with readCallKey.
  side: z.enum(['a', 'b', 'pair']),
  days: z.enum(['1', '7', '30']),
  period: z.enum(['recent', 'around', 'before']).default('recent'),
  asOf: z.iso.datetime({ precision: 0 }).optional(),
})
export const historyOptions = historyScope.extend({ page: z.coerce.number().int().min(1).max(10000) })
// Browsers and the server may use different IANA aliases. Cache only resolved names.
const historyZone = z.string().min(1).max(80).transform((zone, ctx) => {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid time zone' })
    return z.NEVER
  }
})
export const historyStatsOptions = historyScope.extend({ zone: historyZone })
type Source = Pick<Schema['cdr'], 'ID' | 'calldate' | 'caller' | 'called'>

function historySource(db: Kysely<Schema>, leg: Source, { side, days, period, asOf }: z.infer<typeof historyScope>, scopes?: Visibility[]) {
  const { caller: a, called: b, calldate: date } = leg
  const number = side === 'b' ? b : a
  const callMs = sensorMs(date)
  const span = Number(days) * 86400000
  const snapshot = asOf ? Date.parse(asOf) : Math.floor(Date.now() / 1000) * 1000
  const toMs = period === 'before' ? callMs : period === 'around' ? callMs + span / 2 : snapshot
  const fromMs = toMs - span
  // Whole-day offsets preserve the original fractional second at both ends.
  const fraction = period === 'recent' ? '' : date.slice(19)
  const from = sqlDate(new Date(fromMs)) + fraction
  const to = sqlDate(new Date(toMs)) + fraction
  const query = !number || (side === 'pair' && !b) ? null : db.selectFrom('cdr')
    .where(visibilityCondition(scopes))
    .where('calldate', '>=', from).where('calldate', '<=', to)
    .$if(period === 'before', q => q.where(eb => eb.or([eb('calldate', '!=', date), eb('ID', '!=', leg.ID)])))
    .where(eb => side === 'pair' ? eb.or([
      eb.and([eb('caller', '=', a), eb('called', '=', b)]),
      eb.and([eb('caller', '=', b), eb('called', '=', a)])
    ]) : eb.or([eb('caller', '=', number), eb('called', '=', number)]))
  return { query, from, to, fromMs, toMs }
}

export async function subscriberHistory(db: Kysely<Schema>, leg: Source, options: z.infer<typeof historyOptions>, scopes?: Visibility[]) {
  const { query, from, to } = historySource(db, leg, options, scopes)
  const { page } = options
  const size = 15
  const mask = strictestMask(...(scopes ?? []))
  const rows = !query ? [] : await query
    .select(['ID', 'calldate', subscriberColumn('caller', mask), subscriberColumn('called', mask), 'duration', 'lastSIPresponseNum'])
    .orderBy('calldate', 'desc').orderBy('ID', 'desc').limit(size + 1).offset((page - 1) * size).execute()
  return { rows: rows.slice(0, size), more: rows.length > size && page < 10000, from, to }
}

// The history filter includes both endpoint seconds. Keep partial edge buckets.
// Build local boundaries here so MySQL does not need installed time zone tables.
function historyIntervals(from: number, to: number, zone: string, hourly: boolean) {
  const step = hourly ? 3600000 : 86400000
  const local = (ms: number) => Date.parse(wallTime(ms, zone) + 'Z')
  const intervals = []
  for (let start = from; start <= to;) {
    const clock = local(start)
    const boundary = (Math.floor(clock / step) + 1) * step
    const inside = (ms: number) => {
      const wall = local(ms)
      // Split repeated hours when the offset changes, but keep a 25-hour day together.
      return wall < boundary && (!hourly || wall - ms === clock - start)
    }
    let next = start + (boundary - clock)
    if (inside(next) || !inside(next - 1000)) {
      // Only a clock transition requires a search for the first second outside this bucket.
      let lo = start, hi = start + 2 * step
      while (hi - lo > 1000) {
        const mid = lo + Math.floor((hi - lo) / 2000) * 1000
        if (inside(mid)) lo = mid
        else hi = mid
      }
      next = hi
    }
    intervals.push({ start, end: Math.min(to, next - 1000) })
    start = next
  }
  return intervals
}

function rates(calls: number, answered: number, seconds: number) {
  return { calls, answered, asr: calls ? 100 * answered / calls : null, acd: answered ? Math.round(seconds / answered) : null }
}

export async function subscriberStats(db: Kysely<Schema>, leg: Source, options: z.infer<typeof historyStatsOptions>, scopes?: Visibility[]) {
  const { query, fromMs, toMs } = historySource(db, leg, options, scopes)
  const intervals = historyIntervals(Math.floor(fromMs / 1000) * 1000, Math.floor(toMs / 1000) * 1000, options.zone, options.days === '1')
  const cases = intervals.slice(1).map(({ start }, i) => sql`when calldate < ${sqlDate(new Date(start))} then ${i}`)
  const totals = !query ? [] : await query.select([
    sql<number>`case ${sql.join(cases, sql` `)} else ${intervals.length - 1} end`.as('bucket'),
    sql<number>`count(*)`.as('calls'),
    sql<number>`count(connect_duration)`.as('answered'),
    sql<number>`coalesce(sum(connect_duration), 0)`.as('seconds'),
  ]).groupBy('bucket').execute()
  const byIndex = new Map(totals.map(row => [Number(row.bucket), row]))
  let calls = 0, answered = 0, seconds = 0
  const points = intervals.map((interval, i) => {
    const row = byIndex.get(i)
    const count = Number(row?.calls ?? 0), connected = Number(row?.answered ?? 0), talk = Number(row?.seconds ?? 0)
    calls += count
    answered += connected
    seconds += talk
    return { ...interval, ...rates(count, connected, talk) }
  })
  return { points, total: rates(calls, answered, seconds) }
}
