import { sensorMs } from './sensor-clock.ts'
import { sql, type RawBuilder } from 'kysely'
import { strictestMask, type Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'
import { z } from 'zod'
import type { RegistrationCall, RegistrationEvent, RegistrationSip, RegistrationTechnical } from '../../shared/registrations.ts'
import { storedRegistrationState } from './registration-query.ts'
import { remainingSeconds } from './registration-data.ts'
import { sqlDate } from './filters.ts'

const keyTime = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/)
  .refine(v => z.iso.datetime().safeParse(v.replace(' ', 'T') + 'Z').success)
const id = z.string().regex(/^\d{1,20}$/).refine(v => v.length < 20 || v <= '18446744073709551615')
const key = z.strictObject({
  view: z.enum(['active','history','failed']),
  // Archive rows written before the sensor received its ID have a NULL sensor.
  sensorId: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.int().max(4294967295)).optional(),
  id: z.string().max(32), time: keyTime,
})
function validId(q: z.output<typeof key>) {
  return q.view === 'active'
    ? q.sensorId != null && q.id.startsWith(q.sensorId + '-') && id.safeParse(q.id.slice(String(q.sensorId).length + 1)).success
    : id.safeParse(q.id).success
}
const sameSensor = (column: RawBuilder<unknown>, sensorId?: number) =>
  sensorId == null ? sql`${column} is null` : sql`${column}=${sensorId}`
export const registrationKey = key.refine(validId)
export type RegistrationKey = z.output<typeof registrationKey>
export const detailParams = key.extend({
  tab: z.enum(['overview','history','failed','calls']).default('overview'),
  days: z.coerce.number().pipe(z.literal([1,7,30])).default(7),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  scope: z.enum(['endpoint','subscriber','contact']).default('endpoint'),
}).refine(q => q.scope === 'endpoint' || (q.scope === 'subscriber' ? q.tab === 'calls' : q.tab === 'history' || q.tab === 'failed'))
  .refine(validId)
type Params = z.output<typeof detailParams>
export type RegistrationAnchor = {
  source: string, registrar: string, domain: string, sip: RegistrationSip
}

const source = sql`concat_ws(':',inet_ntoa(r.sipcallerip),nullif(r.sipcallerport,0))`
const registrar = sql`concat_ws(':',inet_ntoa(r.sipcalledip),nullif(r.sipcalledport,0))`
function archiveRow(q: RegistrationKey, scopes?: Visibility[]) {
  const table = sql.table(q.view === 'failed' ? 'register_failed' : 'register_state')
  return sql`from ${table} r where r.ID=cast(${q.id} as unsigned) and r.created_at=${q.time}
      and ${sameSensor(sql`r.id_sensor`, q.sensorId)} and ${visibilityCondition(scopes, 'r')} limit 1`
}

type TechnicalRow = Omit<RegistrationTechnical, 'remaining' | 'expiresAt'> & { expiresAt?: number | null }

// Use the same explicit projection for a Manager snapshot and an archive row.
export function registrationTechnical(row: TechnicalRow, now: number): RegistrationTechnical {
  return {
    source: row.source, registrar: row.registrar, state: Number(row.state), counter: row.counter,
    expires: row.expires, expiresAt: row.expiresAt ?? null, remaining: remainingSeconds(row.expiresAt, now),
  }
}

export function registrationTechnicalSql(q: RegistrationKey, scopes?: Visibility[]) {
  const failed = q.view === 'failed'
  const values = failed ? sql`null as expires, r.counter as counter` : sql`r.expires as expires, null as counter`
  return sql<TechnicalRow>`select ${source} as source, ${registrar} as registrar,
    ${storedRegistrationState(failed)} as state, ${values} ${archiveRow(q, scopes)}`
}

export type RegistrationMatch = Omit<RegistrationAnchor, 'sip'> & {
  sip: Pick<RegistrationSip, 'toNumber' | 'contactNumber' | 'contactDomain'>
}

export function registrationMatchSql(q: RegistrationKey, scopes?: Visibility[]) {
  return sql<Omit<RegistrationMatch, 'sip'> & RegistrationMatch['sip']>`
    select ${source} as source, ${registrar} as registrar, coalesce(r.to_domain,'') as domain,
      coalesce(r.to_num,'') as toNumber, coalesce(r.contact_num,'') as contactNumber,
      coalesce(r.contact_domain,'') as contactDomain ${archiveRow(q, scopes)}`
}

export function registrationAnchorSql(q: RegistrationKey, scopes?: Visibility[]) {
  return sql<RegistrationSip & Omit<RegistrationAnchor,'sip'> &
    { fname: string, spool: number | null, expired: number }>`
    select ${source} as source, ${registrar} as registrar, coalesce(r.to_domain,'') as domain,
      r.fname, r.spool_index as spool, ${q.view === 'history' ? sql`r.state=5` : sql`0`} as expired,
      coalesce(r.from_num,'') as fromNumber, '' as fromDomain, '' as fromName,
      coalesce(r.to_num,'') as toNumber, coalesce(r.contact_num,'') as contactNumber,
      coalesce(r.contact_domain,'') as contactDomain, coalesce(r.digestrealm,'') as realm
    ${archiveRow(q, scopes)}`
}

export const relatedPageSize = 12
export function registrationRange(q: Params) {
  const at = sensorMs(q.time)
  const half = q.days * 86400000
  return { from: at - half, to: at + half }
}

// Compare SIP user parts literally. Domains are case-insensitive, never suffix matches.
// The sensor stores these columns in latin1, while the connection uses UTF-8.
function exact(field: RawBuilder<unknown>, value: string, domain = false) {
  const text = sql`convert(coalesce(${field},'') using utf8mb4)`
  return domain
    ? sql`cast(lower(${text}) as binary) = cast(lower(${value}) as binary)`
    : sql`cast(${text} as binary) = cast(${value} as binary)`
}

export function relatedRegistrations(q: Params, row: RegistrationMatch, scopes?: Visibility[]) {
  const { sip, domain, source: src, registrar: dst } = row
  if (!sip.toNumber || !domain) return
  const { from, to } = registrationRange(q)
  const start = sqlDate(new Date(from)), end = sqlDate(new Date(to))
  const page = sql`limit ${relatedPageSize + 1} offset ${(q.page - 1) * relatedPageSize}`
  const endpoint = /^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(src)
  if (q.tab === 'calls') {
    if (!endpoint && q.scope === 'endpoint') return
    const a = sql`(${exact(sql`c.caller`, sip.toNumber)} and ${exact(sql`c.caller_domain`, domain, true)})`
    const b = sql`(${exact(sql`c.called`, sip.toNumber)} and ${exact(sql`c.called_domain`, domain, true)})`
    // The address and port must belong to the same side as the matched subscriber.
    const device = endpoint ? sql`((${a} and c.sipcallerip=inet_aton(${endpoint[1]}) and c.sipcallerport=${Number(endpoint[2])})
      or (${b} and c.sipcalledip=inet_aton(${endpoint[1]}) and c.sipcalledport=${Number(endpoint[2])}))` : sql`false`
    // Keep an indexable candidate predicate. The column collation may fold
    // case and spaces, so the exact side and domain checks still follow.
    const candidates = /^[\x20-\x7e]+$/.test(sip.toNumber)
      ? sql`and (c.caller=${sip.toNumber} or c.called=${sip.toNumber})` : sql``
    const calls = sql<RegistrationCall>`
      select c.ID,c.calldate,c.caller,c.called,c.lastSIPresponseNum,c.duration,
        case when ${device} then 1 else 0 end as endpoint
      from cdr c where ${sameSensor(sql`c.id_sensor`, q.sensorId)} and c.calldate between ${start} and ${end}
        ${candidates}
        and ${visibilityCondition(scopes, 'c')}
        and ${q.scope === 'endpoint' ? device : sql`(${a} or ${b})`}
      order by c.calldate desc,c.ID desc ${page}`
    return { calls }
  }
  if (!endpoint || !dst || (!sip.contactNumber && !sip.contactDomain)) return
  if (q.scope === 'contact' && (!sip.contactNumber || !sip.contactDomain)) return
  const origin = q.scope === 'contact'
    ? sql`r.sipcallerip=inet_aton(${endpoint[1]})` : sql`${source}=${src}`
  const failed = q.tab === 'failed'
  const table = sql.table(failed ? 'register_failed' : 'register_state')
  const fields = failed ? sql`null as expires, r.counter as counter` : sql`r.expires as expires, null as counter`
  const masked = strictestMask(...(scopes ?? []))
  const agent = masked ? sql`` : sql`, coalesce(ua.ua,'') as agent`
  const join = masked ? sql`` : sql`left join cdr_ua ua on ua.id=r.ua_id`
  const events = sql<RegistrationEvent>`
    select r.ID as id, r.created_at as time, ${source} as source, ${storedRegistrationState(failed)} as state,
      ${fields}${agent}
    from ${table} r ${join}
    where ${sameSensor(sql`r.id_sensor`, q.sensorId)} and r.created_at between ${start} and ${end}
      and ${visibilityCondition(scopes, 'r')}
      and ${exact(sql`r.to_num`, sip.toNumber)} and ${exact(sql`r.to_domain`, domain, true)}
      and ${origin} and ${registrar}=${dst}
      and ${exact(sql`r.contact_num`, sip.contactNumber)} and ${exact(sql`r.contact_domain`, sip.contactDomain, true)}
    order by r.created_at desc,r.ID desc ${page}`
  return { events }
}
