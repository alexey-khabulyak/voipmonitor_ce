import type { CallIdField } from './cdr-extra.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { directoryKeys, domainKey, type DirectoryGroup } from '../../shared/directories.ts'
import { callDirectionSql, type nativeTrunkSql } from './call-direction.ts'
import { periodWindows } from './period-windows.ts'
import { addressRange, visibilityCondition } from './visibility.ts'
import { sql, type Kysely, type RawBuilder, type SqlBool, type Expression } from 'kysely'
import { dynamicTable, isDynamicHeader, splitHeaderRule } from '../../shared/cdrHeaders.ts'
import { visibleHeaderValue } from './cdr-headers.ts'
import { applyGroupRules, applyRules, matches } from './rule-sql.ts'
import type { MatchRule } from '../../shared/cdrRules.ts'
import type { TemplateGroup } from '../../shared/cdrTemplates'
import type { Schema } from './db'
import { ipNumber, streamCondition } from './rtp-query.ts'
import { rtpSides } from '../../shared/rtp.ts'
import { summaryConditions } from './cdr-summary.ts'
import { callFilters, sqlDate } from './filters.ts'

type Filters = ReturnType<typeof callFilters.parse> & {
  idField?:CallIdField, headers?:Map<string,string>, directories?:Map<string,DirectoryGroup>, direction?:ReturnType<typeof callDirectionSql>
  nativeTrunks?:ReturnType<typeof nativeTrunkSql>
}

type Predicate = RawBuilder<SqlBool>

// Keep the indexed column bare in the candidate test. Preserve the final
// comparison (including case, whitespace and the original LIKE escape).
function exactBytes(field:RawBuilder<unknown>,value:string):Predicate {
  const exact=sql<SqlBool>`hex(${field}) = hex(${value})`
  return /^[\x20-\x7e]+$/.test(value) ? sql<SqlBool>`(${field} = ${value} and ${exact})` : exact
}

function indexedRule(field:RawBuilder<unknown>,rule:MatchRule,callId=false):Predicate {
  const check=matches(field,rule,callId)
  if(rule.regex || rule.exclude || rule.value.startsWith('%')) return check
  if(!(callId ? /^[\x20-\x7e]+$/ : /^[+0-9*#%-]+$/).test(rule.value)) return check
  return sql<SqlBool>`(${field} like ${rule.value} escape '=' and ${check})`
}

function between(value: RawBuilder<unknown>, min?: number, max?: number): Predicate {
  if (max == null) return sql<SqlBool>`${value} >= ${min ?? 1}`
  if (min == null) return sql<SqlBool>`${value} <= ${max}`
  return sql<SqlBool>`${value} between ${min} and ${max}`
}

const historyKey = sql`h.cdr_ID = cdr.ID and h.calldate = cdr.calldate`
const dtmfKey = sql`d.cdr_ID = cdr.ID and d.calldate = cdr.calldate`

// Full CDR rows project both agents, the SIP response and the spool key.
// Aggregates need only dictionaries referenced by any branch of the filter.
export function callSource(db: Kysely<Schema>, scopes?: Visibility[], filters?: TemplateGroup[], includeReason = false) {
  const agentA = !filters || filters.some(f => f.uaA || f.uaARule)
  const agentB = !filters || filters.some(f => f.uaB || f.uaBRule)
  const response = includeReason || !filters || filters.some(f => f.sipText)
  const next = !filters || filters.some(f => f.callId || f.callIdRule || f.customRule ||
    (f.headerRule && !isDynamicHeader(splitHeaderRule(f.headerRule).name)))
  return db.selectFrom('cdr')
    .where(visibilityCondition(scopes))
    .$if(agentA, q => q.leftJoin('cdr_ua as a', 'a.id', 'cdr.a_ua_id'))
    .$if(agentB, q => q.leftJoin('cdr_ua as b', 'b.id', 'cdr.b_ua_id'))
    .$if(response, q => q.leftJoin('cdr_sip_response as response', 'response.id', 'cdr.lastSIPresponse_id'))
    .$if(next, q => q.leftJoin('cdr_next as n', join => join.onRef('cdr.ID', '=', 'n.cdr_ID').onRef('cdr.calldate', '=', 'n.calldate')))
}

// A selection survives changes to the time window, never changes to visibility.
export function selectedCdrRows(db: Kysely<Schema>, keys: { ID:string, calldate:string }[], scopes: Visibility[] | undefined) {
  return callSource(db, scopes).where(sql<SqlBool>`(cdr.ID, cdr.calldate) in (${sql.join(keys.map(
    key => sql`(cast(${key.ID} as unsigned), ${key.calldate})`
  ))})`)
}

export function filteredCalls(db: Kysely<Schema>, filters: Filters, now: number, groups?: TemplateGroup[], scopes?: Visibility[],
  mode: 'aggregate' | 'rows' | 'overlap' | 'sipSummary' = 'aggregate') {
  const overlap = mode === 'overlap'
  const idField = filters.idField ?? 'n.fbasename'
  let direction = filters.direction
  return callSource(db, scopes, mode === 'rows' ? undefined : [filters, ...(groups ?? [])], mode === 'sipSummary').where(eb => {
    function conditions(f: TemplateGroup & { dtmfSequence?: string }, includePeriod: boolean) {
      const { from, to, hours, sip, number } = f
      const terms: Expression<SqlBool>[] = summaryConditions(f, filters.directories)
      if (includePeriod) {
        const start = from ? Date.parse(from) : now - hours! * 3600000
        const end = to ? Date.parse(to) : now + 1000
        // The sensor writes a CDR when the call is over, so a window that has just
        // closed holds every call that ended in it, not every call that began in it.
        // Keep a calldate range as well, so that MySQL prunes daily partitions.
        if (filters.timeField === 'callend') terms.push(eb('cdr.callend', '>=', sqlDate(new Date(start))), eb('cdr.callend', '<', sqlDate(new Date(end))),
          eb('cdr.calldate', '>=', sqlDate(new Date(start - 86400000))))
        else terms.push(overlap ? eb('cdr.callend', '>', sqlDate(new Date(start))) : eb('cdr.calldate', '>=', sqlDate(new Date(start))))
        terms.push(eb('cdr.calldate', '<', sqlDate(new Date(end))))
      }
      if (number) {
        terms.push(eb.or([
          eb('caller', 'like', '%' + number + '%'), eb('called', 'like', '%' + number + '%')
        ]))
      }
      if (sip !== 'all') {
        terms.push(eb('lastSIPresponseNum', '>=', Number(sip) * 100))
        terms.push(eb('lastSIPresponseNum', '<', Number(sip) * 100 + 100))
      }
      // INSTR treats %, _ and backslashes as literal characters.
      for (const [field, value] of [
        ['caller', f.caller], ['called', f.called], ['callername', f.callerName],
        ['caller_domain', f.callerDomain], ['called_domain', f.calledDomain],
        ['a.ua', f.uaA], ['b.ua', f.uaB], ['response.lastSIPresponse', f.sipText],
      ] as const) {
        // Cast the sensor's latin1 columns to the connection charset before Unicode searches.
        if (value) terms.push(eb(eb.fn<number>('instr', [sql<string>`cast(${sql.ref(field)} as char)`, eb.val(value)]), '>', 0))
      }
      if (f.callDirection) {
        if (!filters.directories) throw new Error('Unresolved IP groups')
        if (filters.nativeTrunks) terms.push(filters.nativeTrunks.condition(f.callDirection))
        else {
          direction ??= callDirectionSql(filters.directories)
          terms.push(sql<SqlBool>`(${direction}) = ${f.callDirection}`)
        }
      }
      for (const key of directoryKeys) {
        const id = f[key]
        if (!id) continue
        const group = filters.directories?.get(id)
        if (!group) throw new Error('Unresolved directory group')
        if (id.startsWith('gui:') && group.kind === 'ua') {
          const side = key === 'uaAGroup' ? 'cdr.a_ua_id' : 'cdr.b_ua_id'
          const match = applyGroupRules(group.entries, rule => matches(sql`ua`, rule))
          terms.push(eb(side, 'in', db.selectFrom('cdr_ua').select('id').where(match)))
        } else if (id.startsWith('gui:') && (group.kind === 'number' || group.kind === 'domain')) {
          const field = key === 'callerGroup' ? sql`cdr.caller` : key === 'calledGroup' ? sql`cdr.called`
            : key === 'callerDomainGroup' ? sql`cdr.caller_domain` : sql`cdr.called_domain`
          terms.push(applyGroupRules(group.entries, rule => matches(field, rule)))
        } else if (key === 'timePeriod') {
          const period = group.period
          if (!period) throw new Error('Unresolved time period')
          // A common filter runs over the union of the template date ranges.
          const windows = (includePeriod ? [f] : groups!).flatMap(range => periodWindows(period,
            range.from ? Date.parse(range.from) : now-range.hours!*3600000,range.to ? Date.parse(range.to) : now+1000))
          terms.push(eb.or(windows.map(([a,b]) =>
            sql<SqlBool>`(cdr.calldate >= ${sqlDate(new Date(a))} and cdr.calldate < ${sqlDate(new Date(b))})`)))
        } else if (key === 'sourceGroup' || key === 'destinationGroup') {
          const field = key === 'sourceGroup' ? sql`cdr.sipcallerip` : sql`cdr.sipcalledip`
          terms.push(eb.or(group.entries.map(value => {
            const [low,high] = addressRange(value)
            return between(field,low,high)
          })))
        } else if (key === 'uaAGroup' || key === 'uaBGroup') {
          // Test the small UA dictionary once. Overlapping patterns cannot duplicate a call.
          const side = key === 'uaAGroup' ? 'cdr.a_ua_id' : 'cdr.b_ua_id'
          const exact = group.entries.filter(value => !value.includes('%'))
          const conditions = group.entries.filter(value => value.includes('%')).map(value =>
            matches(sql`ua`, { value:value.replace(/%+/g,'%').replace(/[=_]/g,'=$&'), regex:false, exclude:false }))
          if (exact.length) conditions.push(sql<SqlBool>`hex(lower(cast(ua as char))) in (${sql.join(exact.map(value => sql`hex(lower(${value}))`))})`)
          terms.push(eb(side, 'in', db.selectFrom('cdr_ua').select('id').where(eb.or(conditions))))
        } else if (key === 'callerDomainGroup' || key === 'calledDomainGroup') {
          const field = key === 'callerDomainGroup' ? sql`cdr.caller_domain` : sql`cdr.called_domain`
          // Match only the whole host. HEX keeps MySQL's accent-insensitive collation out of the comparison.
          const names = group.entries.map(domainKey).flatMap(name => [name, name + '.'])
          terms.push(sql<SqlBool>`hex(lower(${field})) in (${sql.join(names.map(name => sql`hex(${name})`))})`)
        } else {
          const field = key === 'callerGroup' ? sql`cdr.caller` : sql`cdr.called`
          terms.push(eb.or(group.entries.map(value => value.endsWith('%')
            ? sql<SqlBool>`${field} like ${value}` : exactBytes(field,value))))
        }
      }
      if (f.sourceIp) terms.push(eb('sipcallerip', '=', ipNumber(f.sourceIp)))
      if (f.destinationIp) terms.push(eb('sipcalledip', '=', ipNumber(f.destinationIp)))
      if (f.sourcePort) terms.push(eb('sipcallerport', '=', f.sourcePort))
      if (f.destinationPort) terms.push(eb('sipcalledport', '=', f.destinationPort))
      if (f.proxyIp) {
        const dst = ipNumber(f.proxyIp)
        // A chain can contain several hops. Count each call only once.
        terms.push(eb.exists(eb.selectFrom('cdr_proxy as p').select('p.cdr_ID')
          .whereRef('p.cdr_ID', '=', 'cdr.ID').whereRef('p.calldate', '=', 'cdr.calldate').where('p.dst', '=', dst)))
      }
      if (f.cdrId) terms.push(eb('cdr.ID', '=', sql<string>`cast(${f.cdrId} as unsigned)`))
      if (f.sensorId) terms.push(eb('cdr.id_sensor', '=', f.sensorId))
      if (f.sipCode) terms.push(eb('lastSIPresponseNum', '=', f.sipCode))
      // SIP Call-ID is byte-sensitive. Never substitute a sanitized spool filename.
      if (f.callId) terms.push(exactBytes(sql.ref(idField),f.callId))
      if (f.durationMin != null) terms.push(eb('cdr.duration', '>=', f.durationMin))
      if (f.durationMax != null) terms.push(eb('cdr.duration', '<=', f.durationMax))
      if (f.onlyConnected) terms.push(eb('cdr.connect_duration', 'is not', null))
      // Report Generator counts received packets on either leg, including one-way media.
      if (f.onlyCdrWithRtp) terms.push(eb.or([eb('cdr.a_received', '>', 0), eb('cdr.b_received', '>', 0)]))
      if (f.talkMin != null) terms.push(eb('cdr.connect_duration', '>=', f.talkMin))
      if (f.talkMax != null) terms.push(eb('cdr.connect_duration', '<=', f.talkMax))
      for (const [field, input] of [
        [sql`cdr.callername`, f.nameRule],
        [sql`cdr.caller_domain`, f.domainARule], [sql`cdr.called_domain`, f.domainBRule],
        [sql`inet_ntoa(cdr.sipcallerip)`, f.ipARule], [sql`inet_ntoa(cdr.sipcalledip)`, f.ipBRule],
        [sql`a.ua`, f.uaARule], [sql`b.ua`, f.uaBRule], [sql`cdr.lastSIPresponseNum`, f.codeRule],
        [visibleHeaderValue(sql`n.custom_header1`), f.customRule],
      ] as const) {
        if (input) terms.push(applyRules(input, rule => matches(field, rule)))
      }
      if (f.headerRule) {
        const { name,pattern } = splitHeaderRule(f.headerRule)
        const column = filters.headers?.get(name.toLowerCase())
        if (!column) throw new Error('Unresolved CDR header')
        const dynamic = isDynamicHeader(name)
        const raw = sql.ref((dynamic ? 'dh.' : 'n.') + column)
        const callId = name.toLowerCase() === 'call-id'
        const field = callId ? sql`nullif(${raw}, '')` : visibleHeaderValue(raw)
        const match = applyRules(pattern,rule => matches(field,rule,callId))
        const condition = sql<SqlBool>`${field} is not null and (${match})`
        terms.push(dynamic ? sql<SqlBool>`exists (select 1 from ${sql.table(dynamicTable(name))} dh where dh.cdr_ID=cdr.ID
          and dh.calldate=cdr.calldate and ${condition})` : condition)
      }
      if (f.callerRule) terms.push(applyRules(f.callerRule, rule=>indexedRule(sql`cdr.caller`,rule)))
      if (f.calledRule) terms.push(applyRules(f.calledRule, rule=>indexedRule(sql`cdr.called`,rule)))
      if (f.callIdRule) terms.push(applyRules(f.callIdRule, rule =>
        indexedRule(sql.ref(idField), rule, true)))
      if (f.numberRule) terms.push(applyRules(f.numberRule, rule =>
        sql<SqlBool>`(${indexedRule(sql`cdr.caller`, rule)} or ${indexedRule(sql`cdr.called`, rule)})`))
      if (f.method) {
        const total = sql`(select count(*) from cdr_siphistory h
          join cdr_sip_request req on req.id = h.SIPrequest_id
          where ${historyKey} and req.request = ${f.method})`
        terms.push(between(total, f.methodMin, f.methodMax))
      }
      if (f.responseRule) terms.push(applyRules(f.responseRule, rule =>
        sql<SqlBool>`exists (select 1 from cdr_siphistory h join cdr_sip_response resp on resp.id = h.SIPresponse_id
          where ${historyKey} and ${matches(sql`resp.lastSIPresponse`, rule)})`))
      if (f.inviteMin != null || f.inviteMax != null)
        terms.push(between(sql`coalesce(cdr.max_retransmission_invite, 0)`, f.inviteMin, f.inviteMax))
      if (f.dtmfMin != null || f.dtmfMax != null)
        terms.push(between(sql`(select count(*) from cdr_dtmf d where ${dtmfKey})`, f.dtmfMin, f.dtmfMax))
      if (f.dtmfSequence) terms.push(sql<SqlBool>`instr(
        (select group_concat(d.dtmf order by d.firsttime separator '') from cdr_dtmf d where ${dtmfKey}),
        ${f.dtmfSequence}) > 0`)
      for (const side of rtpSides) {
        const condition = streamCondition(f, side)
        if (condition) terms.push(condition)
      }
      return eb.and(terms)
    }

    // One WHERE for both the summary and rows. Matching two alternatives
    // must not count a CDR twice or alter its position in the result.
    if (!groups) return conditions(filters, true)
    return eb.and([conditions(filters, false), eb.or(groups.map(g => conditions(g, true)))])
  })
}
