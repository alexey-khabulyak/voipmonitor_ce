import { sensorBoundary,sensorUtcColumn } from './sensor-clock.ts'
import { jobFilter,jobGroups,jobFilterColumns,type JobFilter } from './native-job-filter.ts'
import { profileAllows } from './native-admin.ts'
import { createError, isError } from 'h3'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import { byTime, previewDays, previewInterval, availableMetrics, metricDecimals, type ExtraMetric, type PreviewGroup, type PreviewMetric,
  type PreviewRow, type ReportPreview } from '../../shared/nativeReportPreview.ts'
import { summarySelection } from '../../shared/nativeReportSummary.ts'
import { utcInstant } from '../../shared/wallTime.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import { alertStats, proxyDetails, rtpDetails, trafficReport, type DetailOptions } from './native-report-details.ts'
import { callDiagnostics } from './native-report-diagnostics.ts'
import { trendReport } from './native-report-trends.ts'
import { dailyCharts } from './native-report-plots.ts'
import { reportPrincipal } from './native-auth.ts'
import { executionColumns, reportAccess, previewEligible } from './native-report-scope.ts'
import { visibilityCondition } from './visibility.ts'

type Settings = DetailOptions & JobFilter & {
  call_problems_type:'from_own_clients'|'from_own_servers'|'from_public_trunks',
  owner_uid:number, use_user_restriction:number|null, cdr_sum_type:PreviewGroup, cdr_sum_columns:string|null,
  cdr_sum_sort_by:string|null, cdr_sum_sort_dir:string|null, cdr_sum_max_rows:number|null,
  cdr_report_max_lines_in_body:number|null, note:string|null, timezone:string|null,
  report_whole_month:'current'|'previous'|null,report_last_days:number, at_or_every:string|null, every_min:number
}
type Bucket = Partial<Record<ExtraMetric,number|string|null>> & {label:string|null, domain?:string|null, calls:number|string, answered:number|string, seconds:number|string|null}

function fail(statusCode:403|422|503):never {
  throw createError({statusCode,statusMessage:'Report preview unavailable'})
}

export function previewRows(buckets:Bucket[],metrics:PreviewMetric[],bodyLines:number|null,group?:PreviewGroup) {
  // The GUI calculates percentages after the summary row limit, before clipping the email.
  if (buckets.length>10000) fail(422)
  const total=buckets.reduce((sum,b)=>sum+Number(b.calls),0)
  // The original counts calls without a UA in the denominator but skips their row.
  const visible=group==='a_ua' || group==='b_ua' ? buckets.filter(b=>b.label) : buckets
  const limit=group && byTime(group) ? null : bodyLines
  return visible.slice(0,limit || visible.length).map(b=>{
    const count=Number(b.calls), answered=Number(b.answered), seconds=Number(b.seconds)
    const row:PreviewRow={label:b.label ?? '',count}
    if (b.domain!==undefined) row.domain=b.domain
    for (const metric of metrics) {
      switch (metric) {
        case 'total_perc': row[metric]=Math.round(1000*count/total)/10; break
        case 'duration_all': row[metric]=seconds ? Math.round(seconds/6)/10 : null; break
        case 'asr_all': row[metric]=Math.round(100*answered/count); break
        case 'acd_all': row[metric]=answered ? Math.round(seconds/answered) : null; break
        default: row[metric]=b[metric]==null ? null : Number(Number(b[metric]).toFixed(metricDecimals[metric]))
      }
    }
    return row
  })
}

type Dimension = {label:RawBuilder<unknown>,domain?:RawBuilder<unknown>,join?:RawBuilder<unknown>}
const groups:Record<PreviewGroup,Dimension> = {
  sipcallerip:{label:sql`inet_ntoa(c.sipcallerip)`}, sipcalledip:{label:sql`inet_ntoa(c.sipcalledip)`},
  caller:{label:sql`c.caller`}, called:{label:sql`c.called`},
  caller_number_domain:{label:sql`c.caller`,domain:sql`c.caller_domain`},
  called_number_domain:{label:sql`c.called`,domain:sql`c.called_domain`},
  lastSIPresponse:{label:sql`s.lastSIPresponse`,join:sql`left join cdr_sip_response s on s.id=c.lastSIPresponse_id`},
  a_ua:{label:sql`ua.ua`,join:sql`left join cdr_ua ua on ua.id=c.a_ua_id`},
  b_ua:{label:sql`ua.ua`,join:sql`left join cdr_ua ua on ua.id=c.b_ua_id`},
  // Report timezone selects the range. The GUI buckets the stored CDR timestamps.
  by_minutes:{label:sql`date_format(c.calldate,'%Y-%m-%d %H:%i')`},
  by_hours:{label:sql`date_format(c.calldate,'%Y-%m-%d %H')`},
  by_days:{label:sql`date_format(c.calldate,'%Y-%m-%d')`},
}
const quality:Record<ExtraMetric,RawBuilder<unknown>>={
  packets_lost_all:sql`avg(if(c.connect_duration is null,null,c.packet_loss_perc_mult1000))/1000`,mos_all:sql`avg(c.mos_min_mult10)/10`,jitter_all:sql`avg(c.jitter_mult10)/10`,
  delay_all:sql`avg(c.delay_avg_mult100)/100`,pdd_all:sql`avg(c.progress_time)`,
  pbd_all:sql`avg(c.post_bye_delay)`,response_time_100_all:sql`avg(c.response_time_100)`,
}
const orders = {
  ...quality,
  cnt_all:sql`count(*)`, total_perc:sql`count(*)`, duration_all:sql`sum(c.connect_duration)`,
  asr_all:sql`count(c.connect_duration)/count(*)`, acd_all:sql`avg(c.connect_duration)`,
}

// range: HTTP API 2 reportSummary runs the report for a given period, wall clock of the report's time zone, last second included.
export async function nativeReportPreview(db:Kysely<Schema>,actor:ServerIdentity,id:number,now=Date.now(),full=false,
  range?:{from:string,through:string}):Promise<ReportPreview> {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const allowed=actor.nativeActions?.reportPreview
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask || !actor.grants.includes('calls') ||
      !actor.nativeActions?.reportDefinitions || !allowed?.length ||
      (actor.restricted && !actor.scopes?.length)) fail(403)
  try {
    const read=async(trx:Kysely<Schema>)=>{
      const fields=[...new Set([...executionColumns(actor),...jobFilterColumns])]
      const row=(await sql<Settings>`select r.report_type,${fields.length ? sql`${sql.join(fields.map(k=>sql.ref('r.'+k)))},` : sql``}r.owner_uid,r.use_user_restriction,r.cdr_sum_type,r.cdr_sum_columns,
          r.cdr_sum_sort_by,r.cdr_sum_sort_dir,r.cdr_sum_max_rows,r.cdr_report_max_lines_in_body,
          case when r.add_note2email=1 then r.note end as note,r.report_whole_month,r.timezone,r.report_last_days,r.at_or_every,r.every_min
        from daily_reports r join users u on u.id=${uid} left join ${sql.table('groups')} g on g.id=u.id_group
        where r.id=${id} and coalesce(u.blocked,0)=0
          and ${profileAllows('can_reports_edit')}
          and ${reportAccess(false,actor)} and ${previewEligible(allowed,actor)}`.execute(trx)).rows[0]
      if (!row) fail(403)
      // An unrestricted job must never widen the viewer's CDR scope.
      const scopes=[...(actor.scopes ?? [])]
      if (row.use_user_restriction===1 && row.owner_uid!==uid) {
        const owner=await reportPrincipal(trx,row.owner_uid)
        if (!owner || !owner.nativeActions?.reportPreview?.length ||
            (row.report_type===114 && !owner.nativeActions.reportExecution?.alerts) ||
            ([1,11,12,113,115,116].includes(row.report_type) && (owner.nativeActions.noRtp || owner.nativeActions.simpleCdr))) fail(403)
        scopes.push(...owner.scopes ?? [])
        if (owner.nativeActions.noRtp && summarySelection(row.cdr_sum_columns).some(key=>['mos_all','packets_lost_all','delay_all','jitter_all'].includes(key))) fail(403)
      }
      const zone=row.timezone || 'UTC'
      let period
      try {
        const instant=(wall:string)=>Date.parse(utcInstant(wall.replace(' ','T'),zone))
        const stamp=(ms:number)=>new Date(ms).toISOString().slice(0,19).replace('T',' ')
        period=range ? {from:range.from,through:range.through,zone,start:stamp(instant(range.from)),end:stamp(instant(range.through)+1000)} :
          row.at_or_every==='every' ? previewInterval(row.every_min,zone,now) : previewDays(row.report_last_days,zone,now,row.report_whole_month)
        if(period.start>=period.end) fail(422)
      } catch { fail(422) }
      const {start,end,...dates}=period
      const filter=jobFilter(row,await jobGroups(trx,[row]),'report')
      if (!filter) fail(422)
      const where=sql`c.calldate>=${sensorBoundary(start)} and c.calldate<${sensorBoundary(end)} and ${visibilityCondition(scopes,'c')} and ${filter.where}`
      if (row.report_type!==14) {
        const base:ReportPreview={...dates,note:row.note,group:'by_days',metrics:[],rows:[]}
        if (row.report_type===116) {
          if (scopes.length) fail(403)
          return {...base,tables:await callDiagnostics(trx,row.call_problems_type,where)}
        }
        if (row.report_type===113 || row.report_type===115) {
          if (scopes.length) fail(403)
          return {...base,...await trendReport(trx,id,row.report_type,now)}
        }
        if (row.report_type===11) {
          if (scopes.length) fail(403)
          return {...base,images:await dailyCharts(trx,id,now)}
        }
        if (row.report_type===1 || row.report_type===12) {
          if (row.report_type===12 && scopes.length) fail(403)
          const details=row.report_type===12 ? proxyDetails : rtpDetails
          const {tables,links}=await details(trx,row,where,full ? null : row.cdr_report_max_lines_in_body)
          return {...base,tables,...full ? {links} : {}}
        }
        if (row.report_type===114) return {...base,tables:await alertStats(trx,row,actor,uid,start,end)}
        if (row.report_type===17 || row.report_type===50) return {...base,tables:await trafficReport(trx,row,visibilityCondition(scopes,'c'),end)}
        fail(422)
      }
      const group=row.cdr_sum_type, chronological=byTime(group)
      const sort=chronological ? 'cnt_all' : row.cdr_sum_sort_by ?? 'cnt_all'
      const metrics=summarySelection(row.cdr_sum_columns)
      const supported=availableMetrics(actor.nativeActions?.reportMetrics,actor.nativeActions?.noRtp)
      if (!allowed.includes(group) || !Object.hasOwn(groups,group) || !Object.hasOwn(orders,sort) || (sort!=='cnt_all' && !supported.some(k=>k===sort)) || new Set(metrics).size!==metrics.length ||
          !metrics.every((key):key is PreviewMetric=>supported.some(metric=>metric===key))) fail(422)

      const {domain,join}=groups[group]
      const format=group==='by_minutes'?'%Y-%m-%d %H:%i':group==='by_hours'?'%Y-%m-%d %H':'%Y-%m-%d'
      const label=chronological?sql`date_format(${sensorUtcColumn(sql`c.calldate`,start,end)},${format})`:groups[group].label
      const order=chronological ? sql`label asc` :
        sql`${orders[sort as keyof typeof orders]} ${row.cdr_sum_sort_dir==='ASC' ? sql`asc` : sql`desc`},label
          ${domain ? sql`,${domain}` : sql``}`
      const extra=metrics.filter((k):k is ExtraMetric=>Object.hasOwn(quality,k))
      const result=await sql<Bucket>`select ${label} as label${domain ? sql`,${domain} as domain` : sql``},count(*) as calls,
          count(c.connect_duration) as answered,sum(c.connect_duration) as seconds
          ${extra.length ? sql`,${sql.join(extra.map(key=>sql`${quality[key]} as ${sql.ref(key)}`))}` : sql``}
        from cdr c ${join ?? sql``} where ${where}
        group by ${label}${domain ? sql`,${domain}` : sql``} order by ${order}
        limit ${chronological ? 10001 : row.cdr_sum_max_rows || 10001}`.execute(trx)
      return {...dates,group,metrics,note:row.note,rows:previewRows(result.rows,metrics,full ? null : row.cdr_report_max_lines_in_body,group)}
    }
    return await (db.isTransaction ? read(db) : db.transaction().setIsolationLevel('repeatable read').execute(read))
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
