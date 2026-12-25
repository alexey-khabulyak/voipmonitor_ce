import { sql } from 'kysely'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'
import { registrationKeys } from '../../shared/registrations.ts'
import { remainingSeconds, type Registration } from './registration-data.ts'
import { sqlDate, type RegistrationQuery } from './filters.ts'

const compare = new Intl.Collator('en', { sensitivity: 'base' })
const addresses = new Intl.Collator('en', { numeric: true })

export function maskedRegistrationFiltersAllowed(q: RegistrationQuery) {
  return !q.search && !q.number && !q.username && !q.domain && !q.agent
    && q.sort !== 'subscriber' && q.sort !== 'agent'
}

export function filterActive(rows: Registration[], q: RegistrationQuery, updated: number) {
  const search = q.search.toLowerCase()
  const filters = registrationKeys.flatMap(key => q[key] ? [{ key, term: q[key].toLowerCase() }] : [])
  // Never sort the shared Manager snapshot in place.
  const matches = rows.filter(row => {
    if (q.sensorId !== undefined && q.sensorId !== row.sensorId) return false
    if (q.state && (remainingSeconds(row.expiresAt, updated) === 0 ? 'due' : 'current') !== q.state) return false
    if (search && !registrationKeys.some(key => row[key].toLowerCase().includes(search))) return false
    return filters.every(({ key, term }) => row[key].toLowerCase().includes(term))
  }).map(({ sip, capture, ...row }) => ({ ...row, remaining: remainingSeconds(row.expiresAt, updated) }))
  type Row = typeof matches[number]
  const order = (a: Row, b: Row) => {
    switch (q.sort) {
      case 'time': return a.time.localeCompare(b.time)
      case 'subscriber': return compare.compare(a.number || a.username, b.number || b.username)
        || compare.compare(a.domain, b.domain) || compare.compare(a.username, b.username)
      case 'source': case 'registrar': return addresses.compare(a[q.sort], b[q.sort])
      case 'sensor': return (a.sensorId ?? 0) - (b.sensorId ?? 0)
      case 'agent': return compare.compare(a.agent, b.agent)
      case 'value': return (a.remaining ?? -1) - (b.remaining ?? -1) || (a.expires ?? -1) - (b.expires ?? -1)
      case 'state': return Number(a.remaining === 0) - Number(b.remaining === 0)
    }
  }
  return matches.sort((a,b) => order(a,b) * (q.dir === 'asc' ? 1 : -1)
    || b.time.localeCompare(a.time) || b.id.localeCompare(a.id))
}

// A successful REGISTER with zero lifetime is a removal in the SQL archive.
export function storedRegistrationState(failed: boolean) {
  return failed ? sql`cast(2 as unsigned)`
    : sql`case when r.state=1 and r.expires=0 then 6 else r.state end`
}

export function registrationSql(q: RegistrationQuery, updated: number, size: number, scopes?: Visibility[]) {
  const failed = q.view === 'failed'
  const table = sql.table(failed ? 'register_failed' : 'register_state')
  const fields = {
    number: sql`coalesce(nullif(r.to_num,''),r.from_num,'')`, username: sql`coalesce(r.digestusername,'')`,
    domain: sql`coalesce(r.to_domain,'')`, agent: sql`coalesce(ua.ua,'')`,
    source: sql`concat_ws(':',inet_ntoa(r.sipcallerip),nullif(r.sipcallerport,0))`,
    registrar: sql`concat_ws(':',inet_ntoa(r.sipcalledip),nullif(r.sipcalledport,0))`,
  }
  // Normalize before filtering and sorting, not just for the current page.
  const state = storedRegistrationState(failed)
  const start = q.from ? new Date(q.from) : new Date(updated - (q.hours ?? 24) * 3600000)
  const end = q.to ? new Date(q.to) : new Date(updated + 1000)
  const conditions = [sql`r.created_at >= ${sqlDate(start)}`, sql`r.created_at < ${sqlDate(end)}`]
  if (scopes?.length) conditions.push(visibilityCondition(scopes, 'r'))
  if (q.sensorId !== undefined) conditions.push(sql`r.id_sensor = ${q.sensorId}`)
  if (q.state) conditions.push(sql`${state} = ${Number(q.state)}`)
  if (q.minAttempts) conditions.push(sql`r.counter >= ${q.minAttempts}`)
  // Use literal substrings even for '%' and '_'. The sensor mixes character sets.
  const contains = (field: ReturnType<typeof sql>, term: string) =>
    sql`locate(convert(${term} using utf8mb4), convert(${field} using utf8mb4) collate utf8mb4_unicode_ci) > 0`
  if (q.search) {
    const any = [...Object.values(fields), sql`r.from_num`]
    conditions.push(sql`(${sql.join(any.map(field => contains(field, q.search)), sql` or `)})`)
  }
  for (const key of registrationKeys) {
    const term = q[key]
    if (term) conditions.push(contains(fields[key], term))
  }
  const base = sql`from ${table} r left join cdr_ua ua on ua.id=r.ua_id where ${sql.join(conditions, sql` and `)}`
  const sort = {
    time: [sql`r.created_at`], subscriber: [sql`coalesce(nullif(r.to_num,''),nullif(r.from_num,''),r.digestusername,'')`, fields.domain, fields.username],
    source: [sql`r.sipcallerip`,sql`r.sipcallerport`], registrar: [sql`r.sipcalledip`,sql`r.sipcalledport`],
    agent: [fields.agent], sensor: [sql`r.id_sensor`], state: [state],
    value: [failed ? sql`r.counter` : sql`r.expires`],
  }[q.sort]
  const dir = q.dir === 'asc' ? sql`asc` : sql`desc`
  const order = sort.map(field => sql`${field} ${dir}`)
  if (q.sort !== 'time') order.push(sql`r.created_at desc`)
  order.push(sql`r.ID desc`)
  const values = failed ? sql`null as expires, r.counter as counter` : sql`r.expires as expires, null as counter`
  return {
    count: sql<{ total: string }>`select count(r.ID) as total ${base}`,
    rows: sql<Registration>`select r.ID as id, r.created_at as time, r.id_sensor as sensorId,
      ${fields.username} as username, ${fields.number} as number, ${fields.domain} as domain,
      ${fields.source} as source, ${fields.registrar} as registrar, ${fields.agent} as agent,
      ${state} as state, ${values} ${base} order by ${sql.join(order)} limit ${size} offset ${(q.page - 1) * size}`,
  }
}
