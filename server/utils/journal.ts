import { labelCallRows } from './native-ip-lookup.ts'
import { resolveNativeGroups } from './native-cdr-groups.ts'
import { analyticsFailure, readLifetime } from './read-queries.ts'
import { journalTotals,keepJournalTotals } from './journal-totals.ts'
import type { CallIdField } from './cdr-extra.ts'
import { sql, type RawBuilder } from 'kysely'
import type { CallDirection } from '../../shared/cdr.ts'
import { callDirectionSql, nativeTrunkSql } from './call-direction.ts'
import { createError, isError, type H3Event } from 'h3'
import { withinPeriodLimit } from '../../shared/timePeriods.ts'
import { directionRequested, maskedFiltersAllowed } from '../../shared/cdrMask.ts'
import type { NumberMask } from '../../shared/visibility.ts'
import { cdrText, subscriberColumn } from './cdr-mask.ts'
import type { TemplateGroup } from '../../shared/cdrTemplates'

// Only these expressions can reach ORDER BY. Sort IPs and codec IDs numerically.
const sortFields = {
  price: sql.ref('cdr.price_customer_mult1000000'), direction: 'direction', ID: 'cdr.ID', calldate: 'cdr.calldate', caller: 'caller', called: 'called',
  source: 'sipcallerip', destination: 'sipcalledip', lastSIPresponseNum: 'lastSIPresponseNum',
  duration: 'duration', connect_duration: 'connect_duration', mos: 'a_mos_min_mult10',
  id_sensor: 'cdr.id_sensor', callend: 'callend', progress_time: 'progress_time',
  payload: 'payload', uaA: sql.ref('a.ua'), uaB: sql.ref('b.ua'), sipText: sql.ref('response.lastSIPresponse'), whohanged: 'whohanged',
} as const

export function callRows(calls: ReturnType<typeof callSource>, mask?: NumberMask, direction?: ReturnType<typeof callDirectionSql>, idField:CallIdField = 'n.fbasename',showPrices=false) {
  const part=(side:'customer'|'operator')=>{
    const col=sql.ref('cdr.price_'+side+'_mult1000000')
    const currency=sql.ref('cdr.price_'+side+'_currency_id')
    return sql`if(${col} is null,null,concat(${side==='customer'?'C: ':'O: '},cast(${col}*0.000001 as decimal(20,6)),
      coalesce((select concat(' ',code) from currency where id=${currency}),'')))`
  }
  const price:RawBuilder<string|null>=showPrices&&!mask ? sql`concat_ws(' / ',${part('customer')},${part('operator')})` : sql`null`
  const directionField:RawBuilder<CallDirection|null> = direction ?? sql`null`
  return calls.select([price.as('price'),directionField.as('direction'), 'cdr.ID', 'id_sensor', 'cdr.calldate', cdrText(idField, mask).as('callId'),
    cdrText('cdr.callername', mask).as('callerName'), cdrText('cdr.caller_domain', mask).as('callerDomain'),
    cdrText('cdr.called_domain', mask).as('calledDomain'),
    'sipcallerport as sourcePort', 'sipcalledport as destinationPort', subscriberColumn('caller', mask),
    subscriberColumn('called', mask), 'duration', 'connect_duration',
    'lastSIPresponseNum', 'a_mos_min_mult10', 'b_mos_min_mult10', 'callend', 'progress_time',
    'payload', 'whohanged', cdrText('a.ua', mask).as('uaA'), cdrText('b.ua', mask).as('uaB'),
    cdrText('response.lastSIPresponse', mask).as('sipText'),
    sql<string | null>`inet_ntoa(sipcallerip)`.as('source'),
    sql<string | null>`inet_ntoa(sipcalledip)`.as('destination')
  ])
}

export function checkCdrMask(event: H3Event, filters: object, groups?: TemplateGroup[]) {
  if (event.context.identity.numberMask && !maskedFiltersAllowed(filters, groups))
    throw createError({ statusCode: 403, statusMessage: 'Filter unavailable with number masking' })
}

export async function journalFilters(event: H3Event, query: Record<string, unknown>, groups?: TemplateGroup[], showDirection = false, groupSummary = false) {
  if ('dtmfSequence' in query) throw createError({ statusCode: 400, statusMessage: 'Use the DTMF header' })
  const parsed = callFilters.safeParse({ ...query, dtmfSequence: getRequestHeader(event, 'x-cdr-dtmf') })
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid call filters' })
  checkCdrMask(event, parsed.data, groups)
  const all = [parsed.data, ...(groups ?? [])]
  // Direction is derived from the IP groups of both parties.
  // A masked account must not get it by asking for the column directly.
  const projectDirection = directionRequested(!!event.context.identity.numberMask, showDirection, parsed.data.sort)
  const identity = event.context.identity
  const showPrices=!!identity.nativeActions?.billingPrices && !identity.numberMask && !identity.restricted
  if(!showPrices && parsed.data.sort==='price') throw createError({statusCode:403})
  const needsDirection = projectDirection || all.some(filter=>filter.callDirection)
  const summary=groupSummary || !!(parsed.data.summaryGroupA || parsed.data.summaryGroupB)
  if (summary && (!identity.grants.includes('directories') || identity.numberMask)) throw createError({statusCode:403})
  if (needsDirection && !identity.nativeActions?.cdrDirection) throw createError({statusCode:403})
  const directories = await resolveNativeGroups(database(),all,undefined,needsDirection,summary)
  if (identity.nativeActions?.simpleCdr && directories) throw createError({statusCode:403})
  const nativeTrunks = needsDirection && directories ? nativeTrunkSql(directories) : undefined
  const direction = projectDirection ? nativeTrunks?.column() : undefined
  if ((groups ?? [parsed.data]).some(f => (parsed.data.timePeriod || f.timePeriod) && !withinPeriodLimit(f)))
    throw createError({statusCode:413,statusMessage:'Time period filter supports up to 366 days'})
  const headers = await resolveHeaderColumns(all,event.context.identity.grants,
    dynamic => headerCatalog(database(),useRuntimeConfig(event).cdrHeaders,
      dynamic ? process.env.VOIPUI_DYNAMIC_HEADERS : ''))
  const idField = event.context.identity.numberMask ? undefined : await resolveCallIdField(database())
  return { ...parsed.data, directories, headers, direction, nativeTrunks, idField, showPrices }
}

export function orderedCalls(calls: ReturnType<typeof callSource>, { sort, dir, direction, idField, showPrices }: Awaited<ReturnType<typeof journalFilters>>, mask?: NumberMask) {
  let records = callRows(calls, mask, direction, idField,showPrices).orderBy(sortFields[sort], dir)
  if (sort === 'mos') records = records.orderBy('b_mos_min_mult10', dir)
  if (sort !== 'calldate') records = records.orderBy('cdr.calldate', dir)
  if (sort !== 'ID') records = records.orderBy('cdr.ID', dir)
  return records
}

export async function callJournal(event: H3Event, query: Record<string, unknown>, groups?: TemplateGroup[]) {
  const read = readLifetime(event.node.res)
  try {
    const filters = await journalFilters(event, query, groups, getRequestHeader(event,'x-cdr-direction')==='1')
    const { page, size } = filters
    const now = Date.now()
    read.options.signal.throwIfAborted()
    const scopes = event.context.identity.scopes
    // Record the baseline first so an insertion during the query cannot be lost.
    const revision = historyDigest(await cdrVersion(scopes, read.options))
    const summary=journalTotals(getRequestHeader(event,'x-cdr-totals'),event.context.identity.id,revision,now,
      at=>filteredCalls(database(),filters,at,groups,scopes).select([
        cdrExpiry(groups ?? [filters], at).as('expiry'),
        sql<number>`count(*)`.as('total'),
        sql<number>`count(case when connect_duration is not null then 1 end)`.as('answered'),
        sql<number>`avg(connect_duration)`.as('average'),
      ]))
    const mask = event.context.identity.numberMask
    const records = orderedCalls(filteredCalls(database(), filters, summary.at, groups, scopes, 'rows'), filters, mask)
    const [stats, rows] = await Promise.all([
      summary.totals ?? summary.query.executeTakeFirstOrThrow(read.options),
      records.limit(size).offset((page - 1) * size).execute(read.options)
    ])
    const grants = event.context.identity.grants
    const [notedKeys, ticketKeys, labelled] = await Promise.all([
      !mask && grants.includes('details') ? notedCallKeys(rows) : [], grants.includes('tickets')
        ? nativeTicketKeys(database(),event.context.identity,rows) : [],
      labelCallRows(database(), event.context.identity, rows),
    ])
    const totals={total:Number(stats.total),answered:Number(stats.answered),
      average:stats.average==null ? null : Math.round(Number(stats.average)),
      expiry:stats.expiry==null ? null : Number(stats.expiry)}
    if(!summary.totals) keepJournalTotals(summary.key,summary.at,totals)
    return {
      total:totals.total, answered:totals.answered, average:totals.average, size, totalsKey:summary.key,
      rows: event.context.identity.nativeActions?.simpleCdr ? rows.map(row=>({
        sourceLabel:undefined,destinationLabel:undefined,price:null,
        ID:row.ID,calldate:row.calldate,caller:row.caller,called:row.called,duration:row.duration,
        lastSIPresponseNum:event.context.identity.nativeActions?.connectedOnly ? null : row.lastSIPresponseNum,
        direction:null,id_sensor:null,callId:null,callerName:null,callerDomain:null,calledDomain:null,
        sourcePort:null,destinationPort:null,connect_duration:null,a_mos_min_mult10:null,b_mos_min_mult10:null,
        callend:null,progress_time:null,payload:null,whohanged:null,uaA:null,uaB:null,sipText:null,source:null,destination:null,
      })) : labelled,
      notedKeys, ticketKeys, updated: now, revision,
      refreshIn: stats.expiry == null ? null : Math.max(0,Number(stats.expiry)*1000-now)
    }
  } catch (error) {
    if(isError(error)) throw error
    throw analyticsFailure(error,'CDR query failed','CDR unavailable')
  } finally {
    read.close()
  }
}
