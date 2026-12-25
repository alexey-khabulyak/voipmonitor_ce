import { countryChanges, type CountryEvent } from './country-changes.ts'
import { geoReader } from './geoip.ts'
import { fraudAggregate } from './fraud.ts'
import { sql, type Kysely } from 'kysely'
import { alertFilters, isCountryAlert, isRtpAlert, type AlertRule, type Measurement } from '../../shared/alerts.ts'
import type { Schema } from './db'
import type { Visibility } from '../../shared/visibility.ts'
import { filteredCalls } from './cdr-query.ts'
import { sqlDate, callFilters } from './filters.ts'
import { rtpDirection, streamMos } from './rtp-query.ts'

export async function measureAlert(db: Kysely<Schema>, rule: AlertRule, end: number, scopes?: Visibility[]): Promise<Measurement> {
  const calls = filteredCalls(db, callFilters.parse(alertFilters(rule, end)), end, undefined, scopes)
  const { metric } = rule
  if (isCountryAlert(metric)) {
    if(scopes?.length) throw new Error('Unrestricted alerts required')
    const geo=await geoReader()
    if(!geo) throw new Error('GeoIP unavailable')
    const boundary=end-rule.minutes*60000
    const start=sqlDate(new Date(boundary))
    const from=sqlDate(new Date(boundary-rule.minutes*60000))
    let rows:CountryEvent[]
    if(metric==='fraudRegisterCountry') {
      rows=(await sql<CountryEvent>`select created_at as time,id_sensor as sensor,
        coalesce(nullif(to_num,''),nullif(from_num,''),digestusername) as subscriber,
        to_domain as domain,sipcallerip as ip from register_state
        where created_at>=${from} and created_at<${sqlDate(new Date(end))} and state=1 and expires>0
        order by created_at,ID limit 50001`.execute(db)).rows
    } else {
      const window=filteredCalls(db,callFilters.parse({...alertFilters(rule,end),from:new Date(boundary-rule.minutes*60000).toISOString().replace('.000','')}),end)
      rows=await window.select([sql<string>`cdr.callend`.as('time'),'cdr.id_sensor as sensor'])
        .select(rule.side==='rtpA'?['cdr.caller as subscriber','cdr.caller_domain as domain','cdr.sipcallerip as ip']:
          ['cdr.called as subscriber','cdr.called_domain as domain','cdr.sipcalledip as ip'])
        .orderBy('cdr.callend').orderBy('cdr.ID').limit(50001).execute()
    }
    if(rows.length>50000) throw new Error('Interval too large for anti-fraud')
    return countryChanges(rule,rows,start,ip=>geo.get(ip)?.country?.iso_code)
  }
  if (metric==='fraudQuota'||metric==='fraudDestination'||metric==='fraudSequential') {
    if (scopes?.length) throw new Error('Unrestricted alerts required')
    const {rows}=await fraudAggregate(rule,calls).execute(db)
    const {samples,largest}=rows[0]!
    return {samples:Number(samples??0), value:metric==='fraudQuota'
      ? largest==null?null:Number(largest)/1000000 : Number(largest??0)}
  }
  if (metric === 'calls' || metric === 'asr') {
    const row = await calls.select([sql<number>`count(*)`.as('n'),
      sql<number>`count(cdr.connect_duration)`.as('answered')]).executeTakeFirstOrThrow()
    const samples = Number(row.n)
    return { samples, value: metric === 'calls' ? samples : samples ? 100 * Number(row.answered) / samples : null }
  }
  const [field, scale] = ({
    acd: [sql`cdr.connect_duration`, 1], pdd: [sql`cdr.progress_time`, 1],
    mos: [streamMos, 10], loss: [sql`r.packet_loss_perc_mult1000`, 1000],
    jitter: [sql`r.avgjitter_mult10`, 10],
  } as const)[metric]
  const source = isRtpAlert(rule) ? calls.innerJoin('cdr_rtp as r', j => j.onRef('r.cdr_ID', '=', 'cdr.ID')
    .onRef('r.calldate', '=', 'cdr.calldate')).where('r.received', '>', 0)
    .where(rtpDirection, '=', rule.side === 'rtpA' ? 4 : 8) : calls
  const row = await source.select([sql<number>`count(${field})`.as('n'),
    sql<number | null>`sum(${field})`.as('total')]).executeTakeFirstOrThrow()
  const samples = Number(row.n)
  return { samples, value: samples ? Number(row.total) / (samples * scale) : null }
}
