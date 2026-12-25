import { z } from 'zod'
import type { ReportFilters } from './reports.ts'
import { sipClassFilter } from './cdrTemplates.ts'
import { mailFields, type MailDelivery } from './mail.ts'
import { wallTime } from './wallTime.ts'

export const summaryDefinition = z.strictObject({
  description: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u),
  dimension: z.enum(['summaryIpA','summaryIpB']),
  sip: sipClassFilter,
})
export type SummaryDefinition = z.infer<typeof summaryDefinition>

export const scheduleSettings = z.strictObject({
  revision: z.int().nonnegative(),
  enabled: z.boolean(),
  ...mailFields,
  summary: summaryDefinition.optional(),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  clock: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().min(1).max(64).refine(zone => {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
  }),
})
export type Schedule = z.infer<typeof scheduleSettings>
export const scheduleDefault: Schedule = {
  revision: 0, enabled: false, recipients: [], mailLanguage: 'en', frequency: 'daily', clock: '06:00', zone: 'UTC',
}
export const frequencies = { daily: 'Ежедневно', weekly: 'По понедельникам', monthly: 'Первого числа месяца' }
export type ReportRun = {
  deliveries?: MailDelivery[],
  id: string, generated: number, due: number, filters: ReportFilters,
  frequency: Schedule['frequency'], zone: Schedule['zone'], status: 'ok' | 'limit' | 'failed', calls: number | null,
}

// Wall clock values are kept as UTC fields. A wall time skipped by a clock change
// keeps the earlier offset, a repeated one uses its first occurrence.
function zoned(wall: number, zone: string) {
  if (zone === 'UTC') return wall
  const read = (ms: number) => Date.parse(wallTime(ms, zone) + 'Z')
  const offsets = [wall - 86400000, wall + 86400000].map(ms => read(ms) - ms)
  const found = offsets.map(offset => wall - offset).filter(ms => read(ms) === wall)
  return found.length ? Math.min(...found) : wall - offsets[0]!
}

export function reportSlot(settings: Schedule, now: number, next = false) {
  const at = (wall: number) => zoned(wall, settings.zone)
  const local = new Date(Date.parse(wallTime(now, settings.zone) + 'Z'))
  local.setUTCHours(0, 0, 0, 0)
  const { frequency } = settings
  if (frequency === 'weekly') local.setUTCDate(local.getUTCDate() - (local.getUTCDay() + 6) % 7)
  if (frequency === 'monthly') local.setUTCDate(1)
  function shift(n: number) {
    if (frequency === 'monthly') local.setUTCMonth(local.getUTCMonth() + n)
    else local.setUTCDate(local.getUTCDate() + n * (frequency === 'weekly' ? 7 : 1))
  }
  const time = Number(settings.clock.slice(0, 2)) * 3600000 + Number(settings.clock.slice(3)) * 60000
  const passed = at(local.getTime() + time) <= now
  if (next && passed) shift(1)
  if (!next && !passed) shift(-1)
  const end = local.getTime()
  shift(-1)
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  const filters: ReportFilters = { from: iso(at(local.getTime())), to: iso(at(end)), number: '', sip: settings.summary?.sip ?? 'all' }
  return { due: at(end + time), filters }
}
