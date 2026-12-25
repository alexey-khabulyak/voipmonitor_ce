import { sensorSql } from './sensor-clock.ts'
import { z } from 'zod'

import { searchFields, checkRanges } from '../../shared/cdrSearch.ts'
import { periodHours, instant, subscriber, sipClassFilter, validPeriod } from '../../shared/cdrTemplates.ts'
import { cdrFields, pageSizes } from '../../shared/cdr.ts'
import { registrationSort, registrationStates } from '../../shared/registrations.ts'

const paging = z.object({
  hours: z.coerce.number().pipe(periodHours).default(24),
  page: z.coerce.number().int().min(1).max(10000).default(1),
})

export const callFilters = paging.extend({
  ...searchFields.shape,
  hours: paging.shape.hours.removeDefault().optional(),
  timeField: z.literal('callend').optional(),
  from: instant.optional(),
  to: instant.optional(),
  size: z.coerce.number().pipe(z.literal(pageSizes)).default(25),
  sort: z.enum(cdrFields).default('calldate'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  number: subscriber.default(''),
  sip: sipClassFilter.default('all'),
}).strict().superRefine(checkRanges).refine(validPeriod).refine(v => !v.timeField || !!v.from).transform(filters => ({ ...filters, hours: filters.hours ?? (filters.from ? undefined : 24) }))

const textFilter = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u).optional()
const integerFilter = z.string().regex(/^\d{1,10}$/).transform(Number)
export const registrationFilters = paging.extend({
  view: z.enum(['active', 'history', 'failed']).default('active'),
  search: z.string().trim().max(100).default(''),
  number: textFilter, username: textFilter, domain: textFilter,
  source: textFilter, registrar: textFilter, agent: textFilter,
  sensorId: integerFilter.pipe(z.int().min(0).max(4294967295)).optional(),
  state: z.string().optional(),
  minAttempts: integerFilter.pipe(z.int().positive().max(4294967295)).optional(),
  sort: z.enum(registrationSort).default('time'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  hours: paging.shape.hours.removeDefault().optional(),
  from: instant.optional(), to: instant.optional(),
}).strict().refine(validPeriod).refine(q =>
  !(q.view === 'active' && q.from) && (!q.minAttempts || q.view === 'failed') &&
  (q.state === undefined || Object.hasOwn(registrationStates[q.view], q.state))
)
export type RegistrationQuery = z.output<typeof registrationFilters>

export function sqlDate(date: Date) {
  return sensorSql(date.getTime())
}
