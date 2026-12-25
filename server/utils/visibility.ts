import type { LiveCall } from '../../shared/live.ts'
import { isIPv4 } from 'node:net'
import { registrationVlan, type Registration } from './registration-data.ts'
import { sql, type SqlBool, type RawBuilder } from 'kysely'
import { scopeList, strictestMask, type Visibility } from '../../shared/visibility.ts'
import { ipNumber } from './rtp-query.ts'
import { liveDomains, liveHeaders, liveVlan } from './live-calls.ts'
import { liveHeaderRule, type LiveHeaders } from './live-header-rules.ts'
import { headerCondition } from './native-header-rules.ts'

export function addressRange(entry: string) {
  const [address, bits] = entry.split('/')
  const size = 2 ** (32 - Number(bits ?? 32))
  const first = Math.floor(ipNumber(address!) / size) * size
  return [first, first + size - 1] as const
}

function compile(scopes: Visibility[]) {
  return scopes.map(scope => ({
    sensors: scopeList(scope.sensors).map(Number),
    vlans: scope.vlans ?? [],
    cdrHeaders:scope.cdrHeaders, messageHeaders:scope.messageHeaders,
    ranges: scopeList(scope.ips).map(addressRange),
    numbers: scopeList(scope.numbers),
    domains: scopeList(scope.domains ?? '').map(domain => domain.toLowerCase()),
    any: scope.combine === 'any',
    proxy: scope.proxy,
  }))
}

// LIKE of the stock GUI: percent is any run of characters, underscore is exactly one character.
// Match literal segments in order without interpreting phone strings as regular expressions.
export function numberRestriction(pattern:string,value:string) {
  const at=(part:string,from:number)=>from>=0 && from+part.length<=value.length &&
    [...part].every((char,i)=>char==='_' || char===value[from+i])
  if(!pattern.includes('%')) return value.length===pattern.length && at(pattern,0)
  const parts=pattern.split('%')
  const first=parts.shift()!,last=parts.pop()!
  if(!at(first,0) || !at(last,value.length-last.length)) return false
  let next=first.length
  for(const part of parts) {
    let found=next
    while(found+part.length<=value.length && !at(part,found)) found++
    if(found+part.length>value.length) return false
    next=found+part.length
  }
  return next<=value.length-last.length
}
const wildcard=(entry:string)=>/[%_]/.test(entry)

// Compile once per visibility policy without changing the Manager snapshot.
export function endpointVisibility(scopes: Visibility[]) {
  const policies = compile(scopes).map(p=>({...p, headerRule:p.cdrHeaders?.length ? liveHeaderRule(p.cdrHeaders) : undefined}))
  const sensor = (id: number | null | undefined) => policies.every(p => !p.sensors.length || (id != null && p.sensors.includes(id)))
  const address = (endpoint: string) => {
    const host = endpoint.replace(/:\d+$/, '')
    return isIPv4(host) ? ipNumber(host) : NaN
  }
  const match = (id: number | null | undefined, a: string, b: string, numbers: string[], proxies: string[] = [], domains: string[] = [], vlan?:number|null, headers?:LiveHeaders) => {
    if (!policies.length) return true
    if (!sensor(id)) return false
    const source = address(a), destination = address(b)
    return policies.every(p => {
      const inRange = (ip:number) => p.ranges.some(([lo, hi]) => ip >= lo && ip <= hi)
      const byIp = inRange(source) || inRange(destination) ||
        (p.proxy && proxies.some(ip => isIPv4(ip) && inRange(ipNumber(ip))))
      const byNumber = p.numbers.some(n => numbers.some(value=>numberRestriction(n,value)))
      if (p.domains.length && !domains.length) return false
      const byDomain = domains.some(domain => p.domains.some(entry =>
        wildcard(entry) ? numberRestriction(entry,domain.toLowerCase()) : entry===domain.toLowerCase()))
      const byHeader=p.headerRule?.(headers)
      if ((p.headerRule && byHeader===undefined) || p.messageHeaders?.length) return false
      if (p.vlans.length && vlan==null) return false
      const byVlan = vlan!=null && p.vlans.includes(vlan)
      if (p.any && (p.ranges.length || p.numbers.length || p.domains.length || p.vlans.length || p.headerRule))
        return byIp || byNumber || byDomain || byVlan || byHeader===true
      return (!p.ranges.length || byIp) && (!p.numbers.length || byNumber) && (!p.domains.length || byDomain) &&
        (!p.vlans.length || byVlan) && (!p.headerRule || byHeader===true)
    })
  }
  return { sensor, match, numberMask:strictestMask(...scopes) }
}

export function visibleSensors(scopes: Visibility[] = []) {
  return endpointVisibility(scopes).sensor
}

export function registrationVisibility(scopes: Visibility[] = []) {
  // REGISTER has no CDR/MESSAGE header predicate, even in OR mode.
  const { sensor, match } = endpointVisibility(scopes.map(({cdrHeaders,messageHeaders,...scope})=>scope))
  const visible = (row: Registration) => match(row.sensorId, row.source, row.registrar, [row.number], [], [row.domain], row[registrationVlan])
  return { sensor, visible }
}

export function liveVisibility(scopes: Visibility[] = []) {
  // The GUI sends the CDR header condition to listcalls, never the MESSAGE condition.
  const { sensor, match } = endpointVisibility(scopes.map(({messageHeaders,...scope})=>scope))
  const visible = (row: LiveCall & { [liveVlan]?:number|null, [liveDomains]?:string[], [liveHeaders]?:LiveHeaders }) =>
    match(row.sensorId, row.source, row.destination, [row.caller, row.called], row.proxies, row[liveDomains], row[liveVlan], row[liveHeaders])
  return { sensor, visible }
}

// Apply each policy independently, outside the user's filter/template expression.
// The registration number is the same To (or fallback From) shown in the journal.
export function visibilityCondition(scopes: Visibility[] = [], table: 'cdr' | 'c' | 'r' | 'message' | 'sip_msg' = 'cdr') {
  const terms: RawBuilder<unknown>[] = []
  const ref = (column: string) => sql.ref(table + '.' + column)
  if ((table==='cdr' || table==='c') && scopes.some(scope=>scope.connectedOnly)) {
    terms.push(sql`${ref('connect_duration')} is not null`)
  }
  const transaction = table === 'sip_msg'
  const fields = table === 'r'
    ? [sql`case when length(r.to_num) > 0 then r.to_num else r.from_num end`]
    : transaction ? [ref('number_src'), ref('number_dst')] : [ref('caller'), ref('called')]
  const domainFields = table === 'r' ? [ref('to_domain')]
    : transaction ? [ref('domain_src'), ref('domain_dst')] : [ref('caller_domain'), ref('called_domain')]
  for (const { sensors, ranges, numbers, domains, vlans, cdrHeaders, messageHeaders, any, proxy } of compile(scopes)) {
    if (sensors.length) terms.push(sql`${ref('id_sensor')} in (${sql.join(sensors)})`)
    const parties: RawBuilder<unknown>[] = []
    if ((table==='cdr' || table==='c') && cdrHeaders?.length) parties.push(headerCondition(table,cdrHeaders))
    if (table==='message' && messageHeaders?.length) parties.push(headerCondition(table,messageHeaders))
    if (vlans.length) parties.push(sql`${ref('vlan')} in (${sql.join(vlans)})`)
    if (ranges.length) {
      const match = (column: RawBuilder<unknown>) => sql`(${sql.join(ranges.map(([lo, hi]) =>
        sql`${column} between ${lo} and ${hi}`), sql` or `)})`
      const endpoints = transaction ? [match(ref('ip_src')), match(ref('ip_dst'))]
        : [match(ref('sipcallerip')), match(ref('sipcalledip'))]
      if (proxy && (table === 'cdr' || table === 'c')) endpoints.push(sql`exists (select 1 from cdr_proxy p
        where p.cdr_ID = ${ref('ID')} and p.calldate = ${ref('calldate')} and ${match(sql`p.dst`)})`)
      parties.push(sql`(${sql.join(endpoints, sql` or `)})`)
    }
    if (numbers.length) {
      const matches = numbers.flatMap(n => fields.map(field => wildcard(n)
        ? /[a-z]/i.test(n) ? sql`cast(${field} as binary) like cast(${n} as binary)` : sql`${field} like ${n}`
        : sql`hex(${field}) = hex(${n})`))
      parties.push(sql`(${sql.join(matches, sql` or `)})`)
    }
    if (domains.length) {
      // Ignore ASCII case, but never let accent-insensitive collation or LIKE expand access.
      const exact=domains.filter(domain=>!wildcard(domain)), masks=domains.filter(wildcard)
      const matches = domainFields.flatMap(field => [
        ...(exact.length ? [sql`hex(lower(${field})) in (${sql.join(exact.map(domain => sql`hex(${domain})`))})`] : []),
        ...masks.map(mask => sql`cast(lower(${field}) as binary) like cast(${mask} as binary)`)])
      parties.push(sql`(${sql.join(matches, sql` or `)})`)
    }
    if (parties.length) terms.push(sql`(${sql.join(parties, any ? sql` or ` : sql` and `)})`)
  }
  return terms.length ? sql<SqlBool>`(${sql.join(terms, sql` and `)})` : sql<SqlBool>`1 = 1`
}
