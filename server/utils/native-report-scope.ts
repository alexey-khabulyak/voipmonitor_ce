import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { proxyColumns, rtpColumns, alertColumns, trafficColumns } from '../../shared/nativeReportParameters.ts'
import { sql } from 'kysely'
import type { Identity } from '../../shared/access.ts'
import { reportTypeNames } from '../../shared/nativeReports.ts'
import { timeGroups, availableMetrics, type PreviewGroup } from '../../shared/nativeReportPreview.ts'

// The two report tabs still require separate permissions. Only an
// unrestricted administrator can see other owners' private reports.
export function reportAccess(write:boolean, actor:Identity, resource:'daily_reports'|'alerts'='daily_reports') {
  const admin=!actor.restricted && actor.grants.includes('users') && actor.grants.includes('groups')
  const personal = write ? sql`a.type='user_w'` : sql`a.type in ('user_r','user_w')`
  const group = write ? sql`a.type='group_w'` : sql`a.type in ('group_r','group_w')`
  return sql`(r.private is null or r.private=0 or (r.private=1 and (
    r.owner_uid=u.id
    ${admin ? sql`or (${effectiveAdmin})` : sql``}
    or exists (select 1 from ${sql.table(resource+'_users_groups')} a where ${sql.ref('a.'+resource+'_id')}=r.id and (
      (${personal} and a.user_id=u.id)
      or (${group} and u.id_group>0 and a.group_id=u.id_group)
    ))
  )))`
}

export function editableDisabledReport(id:number,uid:number,actor:Identity) {
  // The same scope guards the read, the locked snapshot and the final UPDATE.
  return sql`r.id=${id} and ${scheduleEligible()} and exists (
    select 1 from users u left join ${sql.table('groups')} g on g.id=u.id_group
    where u.id=${uid} and coalesce(u.blocked,0)=0
      and ${profileAllows('can_reports_edit')}
      and ${reportAccess(true,actor)})`
}

export function scheduleEligible() {
  return sql`r.disable=1 and coalesce(r.owner_uid_custom_login,0)=0
    and r.report_type in (${sql.join(Object.keys(reportTypeNames).map(Number))})`
}

export const previewColumns = ['owner_uid_custom_login','use_user_restriction','data_table',
  'at_or_every','every_min','every_interval_offset_min','maximum_oldest_cdr_hour','maximum_oldest_cdr_min',
  'note','add_note2email','send_if','report_whole_month','config_filter_cdr','ip','number','cb_ip_groups_id','cb_number_groups_id',
  'cdr_sum_type','cdr_sum_columns','cdr_sum_sort_by','cdr_sum_sort_dir','cdr_sum_max_rows','cdr_report_max_lines_in_body']

const supportedRtp=new Set(['mos_lt','jitter_gt','packets_lost_perc_gt','duration_gt','pdd_gt','pdd_lt','one_way','without_stream','ip','number'])
export function executionColumns(actor:Identity) {
  const options=actor.nativeActions?.reportExecution
  return [...new Set([...(options?.rtp ? [...rtpColumns,'custom_columns_enable'] : []),
    ...options?.diagnostics ? ['call_problems_type','call_problems_charts','call_problems_charts_3d'] : [],
    ...options?.plots ? ['chart_enable_shadow'] : [],
    ...(options?.plots || options?.trends || options?.comparison) ? ['send_pdf'] : [],
    ...options?.chartPdf ? ['pdf_page_orientation','chart_pdf_image_format'] : [],
    ...options?.proxy ? [...proxyColumns,'custom_columns_enable'] : [],
    ...options?.traffic ? trafficColumns : [], ...options?.alerts ? alertColumns : []])]
}

function otherTypes(actor:Identity) {
  const options=actor.nativeActions?.reportExecution
  const types=[]
  if (options?.rtp && !actor.nativeActions?.noRtp && !actor.nativeActions?.simpleCdr) {
    const unused=rtpColumns.filter(key=>!supportedRtp.has(key)).map(key=>options.rtpSides && ['mos_side','jitter_side','packets_lost_side'].includes(key)
      ? sql`coalesce(${sql.ref('r.'+key)},0) in (0,1,2)` : key==='rtp_ip'
      ? sql`coalesce(r.rtp_ip,'')=''` : sql`coalesce(${sql.ref('r.'+key)},0)=0`)
    types.push(sql`(r.report_type=1 and coalesce(r.custom_columns_enable,0)=0 and ${sql.join(unused,sql` and `)})`)
  }
  if (options?.diagnostics && !actor.restricted && !actor.nativeActions?.noRtp && !actor.nativeActions?.simpleCdr)
    types.push(sql`(r.report_type=116 and coalesce(r.ip,'')='' and coalesce(r.number,'')=''
      and r.call_problems_type in ('from_own_clients','from_own_servers','from_public_trunks')
      and coalesce(r.call_problems_charts,0)=0 and coalesce(r.call_problems_charts_3d,0)=0)`)
  const charts=[...options?.plots ? [11] : [],...options?.trends ? [113] : [],...options?.comparison ? [115] : []]
  if (charts.length && !actor.restricted && !actor.nativeActions?.noRtp && !actor.nativeActions?.simpleCdr)
    types.push(sql`(r.report_type in (${sql.join(charts)}) and coalesce(r.ip,'')='' and coalesce(r.number,'')=''
      and (coalesce(r.send_pdf,0)=0 ${options?.chartPdf ? sql`or (r.send_pdf=1 and coalesce(r.pdf_page_orientation,0) in (0,1)
        and (r.report_type<>11 or r.chart_pdf_image_format=2))` : sql``}) and coalesce(r.timezone,'') in ('','UTC')
      and r.at_or_every='at' and r.report_last_days=1 and coalesce(r.report_whole_month,'')='')`)
  if (options?.proxy && !actor.restricted && !actor.nativeActions?.noRtp && !actor.nativeActions?.simpleCdr) {
    types.push(sql`(r.report_type=12 and coalesce(r.custom_columns_enable,0)=0
      and coalesce(r.ip,'')='' and coalesce(r.number,'')='' and coalesce(r.cb_pmd_proxy_ip_groups_id,0)=0
      and r.pmd_cdr_custom_headers_id>0 and length(r.pmd_proxy_ip)>0
      and r.pmd_mos_border_1 between 0 and 5 and r.pmd_mos_border_2 between 0 and 5)`)
  }
  if (options?.alerts && !actor.restricted)
    types.push(sql`(r.report_type=114 and coalesce(r.ip,'')='' and coalesce(r.number,'')='')`)
  if (options?.traffic)
    types.push(sql`(r.report_type in (17,50) and coalesce(r.ip,'')='' and coalesce(r.number,'')=''
      and coalesce(r.timezone,'') in ('','UTC') and r.cc_interval_type in (1,2,3) and r.cc_interval_count between 1 and 10080
      and coalesce(r.cc_aggreg_type,0)=0 and coalesce(r.cc_interval_agregation,0)=0
      and coalesce(r.cc_interval_days_of_week,'')='')`)
  return types.length ? sql`or ${sql.join(types,sql` or `)}` : sql``
}

// Never broaden a saved filter when previewing a report. Unsupported reports stay in the list.
export function previewEligible(groups:PreviewGroup[],actor:Identity) {
  const keys=availableMetrics(actor.nativeActions?.reportMetrics,actor.nativeActions?.noRtp).join('|')
  const pattern='^(('+keys+')(,('+keys+'))*)?$'
  return sql`coalesce(r.owner_uid_custom_login,0)=0 and r.owner_uid>0
    and coalesce(r.use_user_restriction,0) in (0,1) and coalesce(r.data_table,'cdr')='cdr'
    and coalesce(r.send_if,0) in (0,1,2)
    and ((coalesce(r.at_or_every,'at')='at' and
      (r.report_whole_month in ('current','previous') or (coalesce(r.report_whole_month,'')='' and r.report_last_days between 1 and 365)))
      or (r.at_or_every='every' and r.every_min between 1 and 1440 and coalesce(r.every_interval_offset_min,0)=0
        and coalesce(r.maximum_oldest_cdr_hour,0)=0 and coalesce(r.maximum_oldest_cdr_min,0)=0))
    and (r.report_type in (1,14) or (trim(coalesce(r.config_filter_cdr,'')) in ('','[]','{}')
    and coalesce(r.cb_ip_groups_id,0)=0 and coalesce(r.cb_number_groups_id,0)=0))
    and ((r.report_type=14
    and r.cdr_sum_type in (${sql.join(groups)})
    and coalesce(r.cdr_sum_columns,'') regexp ${pattern}
    and (r.cdr_sum_type in (${sql.join(timeGroups)}) or (
      coalesce(r.cdr_sum_sort_by,'cnt_all') in ('cnt_all',${sql.join(availableMetrics(actor.nativeActions?.reportMetrics,actor.nativeActions?.noRtp))})
      and coalesce(r.cdr_sum_sort_dir,'DESC') in ('ASC','DESC')
      and coalesce(r.cdr_sum_max_rows,0) between 0 and 10000 and coalesce(r.cdr_report_max_lines_in_body,0)>=0))) ${otherTypes(actor)})`
}
