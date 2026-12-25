import { rtpSideColumns } from './native-rtp-side.ts'
import { smtpRecipients } from './mail.ts'
import { deliveryPlan } from './native-report-mail.ts'
import { jobFilter,jobGroups,jobFilterColumns,type JobFilter } from './native-job-filter.ts'
import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { NativeReportCreate, NativeReportRequest, NativeReportPage, NativeReportRename } from '../../shared/nativeReports.ts'
import type { Identity } from '../../shared/access.ts'
import { writableReportAccess } from './native-report-access.ts'
import { scheduleColumns } from '../../shared/nativeReportSchedule.ts'
import { outputColumns, outputOptions } from '../../shared/nativeReportOutput.ts'
import { timeGroups, extraMetrics, type ExtraMetric, type PreviewGroup } from '../../shared/nativeReportPreview.ts'
import { parameterColumns, proxyColumns, rtpColumns, trafficColumns, alertColumns } from '../../shared/nativeReportParameters.ts'
import { parameterPolicy } from './native-report-parameters.ts'
import { nativeHeaderCatalog } from './native-header-rules.ts'
import { dailyChartTemplates } from './native-report-plots.ts'
import { chartReadColumns,chartPolicy,trendReadColumns } from './native-report-charts.ts'
import { reportAccess, previewColumns, previewEligible, scheduleEligible } from './native-report-scope.ts'
import { canCopyReports } from './native-report-copy.ts'
import { canDeleteReports } from './native-report-delete.ts'

const scope = ['id','descr','owner_uid','private']
const acl = ['daily_reports_id','type','user_id','group_id']
const definitions = ['report_type','disable','timezone','last_run_at','report_last_days']
const sent = ['id','daily_reports_id','day','send_time','subject','send_email']

const insertFields = ['descr','report_type','disable','owner_uid','owner_name','private','use_user_restriction',
  'email','report_last_days','at_or_every','at_hour','at_min','send_pdf','send_if']
export const reportColumns = [...new Set([...scope, ...acl, ...definitions, ...sent, 'content', ...insertFields, ...scheduleColumns, ...outputColumns, ...previewColumns, ...parameterColumns, 'custom_columns_enable', 'owner_uid_custom_login'])]

export function nativeReportTables(columns: {source:string, col:string, encoding?:string|null, can_update?:number|string|null, can_write?:number|string|null, can_insert?:number|string|null}[]) {
  const has = (table:string, fields:string[]) => fields.every(key => columns.some(c => c.source === table && c.col === key))
  const visible = has('daily_reports', scope) && has('daily_reports_users_groups', acl)
  const rename = columns.some(c => c.source === 'daily_reports' && c.col === 'descr' && (c.can_write === 1 || c.can_write === '1'))
  const profiles = ['users','groups'].every(table => has(table, ['can_reports_edit','create_only_private_reports']))
  const create = visible && profiles && has('daily_reports', definitions) && insertFields.every(key =>
    columns.some(c => c.source === 'daily_reports' && c.col === key && (c.can_insert === 1 || c.can_insert === '1')))
  const settings = visible && profiles && has('daily_reports', ['owner_uid_custom_login','use_user_restriction'])
  const writable = (key:string)=>columns.some(c=>c.source==='daily_reports' && c.col===key && Number(c.can_update)===1)
  const transfer = settings && writable('owner_uid') && writable('owner_name') && has('users',['name'])
  const privacy = settings && writable('private')
  const groups = has('cb_email_groups',['id','descr'])
  const fields = scheduleColumns.filter(key=>writable(key) && (key!=='cb_email_groups_id' || groups))
  const schedule = visible && fields.length && has('daily_reports',[...definitions,...scheduleColumns,'owner_uid_custom_login']) &&
    ['users','groups'].every(source=>has(source,['can_reports_edit']))
  const editable = visible && has('daily_reports',[...definitions,'owner_uid_custom_login']) &&
    ['users','groups'].every(source=>has(source,['can_reports_edit']))
  const preview:PreviewGroup[]=[]
  if (editable && has('daily_reports',previewColumns) && has('cdr',['calldate','connect_duration'])) {
    for (const key of ['sipcallerip','sipcalledip','caller','called'] as const) {
      if (has('cdr',[key])) preview.push(key)
    }
    preview.push(...timeGroups)
    if (has('cdr',['lastSIPresponse_id']) && has('cdr_sip_response',['id','lastSIPresponse'])) preview.push('lastSIPresponse')
    if (has('cdr_ua',['id','ua'])) {
      if (has('cdr',['a_ua_id'])) preview.push('a_ua')
      if (has('cdr',['b_ua_id'])) preview.push('b_ua')
    }
    if (has('cdr',['caller','caller_domain'])) preview.push('caller_number_domain')
    if (has('cdr',['called','called_domain'])) preview.push('called_number_domain')
  }
  const metrics=(Object.keys(extraMetrics) as ExtraMetric[]).filter(key=>has('cdr',[extraMetrics[key]]))
  const stats=has('cdr_stat_values',['from_time','addr','count_all','count_connected']) && has('daily_reports',['send_pdf'])
  const execution={
    chartPdf:has('daily_reports',['pdf_page_orientation','chart_pdf_image_format']),
    trends:stats && has('daily_reports_cdr_trends_3d_charts',trendReadColumns),
    comparison:stats && has('daily_reports',['cdr_trends_comp_chart_config']),
    emailGroups:has('cb_email_groups',['id','email']),
    diagnostics:has('daily_reports',['call_problems_type','call_problems_charts','call_problems_charts_3d']) &&
      has('cdr',['a_mos_min_mult10','a_saddr','b_saddr','sipcallerip','sipcalledip']) &&
      has('cb_ip_groups',['ip','trunk','server']) && has('report_problems_settings',['mos_intervals']),
    plots:has('daily_reports_charts',chartReadColumns) && has('daily_reports',['send_pdf','chart_enable_shadow']) &&
      has('cdr',['mos_min_mult10','packet_loss_perc_mult1000','jitter_mult10']),
    proxy:has('daily_reports',[...proxyColumns,'custom_columns_enable']) && has('cdr_next',['cdr_ID','calldate','fbasename']) &&
      has('cdr',['ID','duration','payload','sipcallerip','sipcalledip','caller','called','a_mos_min_mult10','b_mos_min_mult10']),
    rtpSides:has('cdr',rtpSideColumns),
    rtp:has('daily_reports',[...rtpColumns,'custom_columns_enable']) && has('cdr_next',['cdr_ID','calldate']) &&
      has('cdr',['ID','duration','payload','sipcallerip','sipcalledip','caller','called','a_saddr','b_saddr','progress_time',
        'mos_min_mult10','jitter_mult10','packet_loss_perc_mult1000','a_rtcp_loss','b_rtcp_loss']),
    links:['daily_reports_sended_id','cdr_id'].every(key=>columns.some(c=>c.source==='daily_reports_cdr' && c.col===key && Number(c.can_insert)===1)),
    traffic:has('daily_reports',trafficColumns) && has('cdr',['duration']),
    alerts:has('daily_reports',alertColumns) && has('alerts_sended',['alerts_id','send_time']) &&
      has('alerts',scope) && has('alerts_users_groups',['alerts_id','type','user_id','group_id']),
  }
  const archive=visible && has('daily_reports_sended',[...sent,'content']) &&
    ['users','groups'].every(t=>has(t,['can_reports_show_sent']))
  const send=preview.length && has('daily_reports',[...scheduleColumns,'cdr_report_in_attachment','csv_attachment_format'])
  const toggle=send && writable('disable') && writable('last_run_at') &&
    [...sent.slice(1),'content'].every(key=>columns.some(c=>c.source==='daily_reports_sended' && c.col===key && Number(c.can_insert)===1))
  const readable=outputColumns.filter(key=>has('daily_reports',[key]))
  const outputFields=readable.filter(writable)
  const output=editable && outputFields.length ? {columns:readable,fields:outputFields,
    summary:has('daily_reports',['cdr_sum_type']),interval:has('daily_reports',['at_or_every'])} : undefined
  const parameters=editable ? parameterPolicy(has,writable,chartPolicy(columns),chartPolicy(columns,113)) : undefined
  const period = visible && has('daily_reports',[...definitions,'report_whole_month','at_or_every'])
  return { ...(create ? {create:true} : {}), ...(visible && rename ? {rename:true} : {}),
    ...(period ? {period:true} : {}),
    ...(schedule ? {schedule:{fields,groups}} : {}),
    ...(preview.length ? {preview} : {}),
    ...(preview.length && (execution.trends || execution.comparison || execution.diagnostics || execution.plots || execution.proxy || execution.rtp || execution.traffic || execution.alerts || execution.emailGroups) ? {execution} : {}),
    ...(preview.length && metrics.length ? {metrics} : {}),
    ...(archive ? {archive:true} : {}),
    ...(send ? {send:true} : {}),
    ...(toggle ? {toggle:true} : {}),
    ...(output ? {output} : {}),
    ...(parameters ? {parameters} : {}),
    ...(transfer ? {transfer:true} : {}), ...(privacy ? {privacy:true} : {}),
    definitions: visible && has('daily_reports', definitions), sent: visible && has('daily_reports_sended', sent) }
}

export async function createNativeReport(db: Kysely<Schema>, actor: Identity, report: NativeReportCreate) {
  const uid = actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1]
  const policy = actor.nativeActions?.reportCreate
  if (!uid || actor.pending || actor.provider !== 'voipmonitor' || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy || (policy.privateOnly && !report.private) ||
      (!policy.admin && !report.useRestrictions)) throw createError({statusCode:403})
  const [hour,minute] = report.time.split(':').map(Number)
  // Recheck the effective profile in the INSERT. Ownership and the disabled
  // state are server-controlled, including for directly assigned admins.
  const result = await sql`insert into daily_reports (${sql.join(insertFields.map(key => sql.ref(key)))})
    select ${report.name},1,1,u.id,u.username,${Number(report.private)},${Number(report.useRestrictions)},
      ${report.email},${report.days},'at',${hour},${minute},0,0
    from users u left join ${sql.table('groups')} g on g.id=u.id_group
    where u.id=${Number(uid)} and coalesce(u.blocked,0)=0
      and ${profileAllows('can_reports_edit')}
      and (case when coalesce(u.id_group,0)=0 then u.create_only_private_reports else g.create_only_private_reports end)=${Number(policy.privateOnly)}
      ${policy.admin ? sql`and ${effectiveAdmin}` : sql``}`.execute(db)
  if (result.numAffectedRows !== BigInt(1)) throw createError({statusCode:409,statusMessage:'Report permissions changed'})
  return {ok:true}
}

export async function renameNativeReport(db: Kysely<Schema>, actor: Identity, change: NativeReportRename) {
  const uid = actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1]
  if (!uid || actor.pending || actor.provider !== 'voipmonitor' || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !actor.nativeActions.reportRename)
    throw createError({statusCode:403})
  // Match exact bytes, including case and trailing spaces, even under utf8_general_ci.
  const unchanged = change.previous === null ? sql`r.descr is null` : sql`r.descr is not null and hex(r.descr)=hex(${change.previous})`
  const result = await sql`update daily_reports as r set descr=${change.name}
    where r.id=${change.id} and ${unchanged}
      and exists (select 1 from users u where u.id=${Number(uid)} and ${reportAccess(true,actor)})`.execute(db)
  if (result.numAffectedRows !== BigInt(1)) throw createError({statusCode:409,statusMessage:'Report changed or unavailable'})
  return {ok:true}
}

export async function nativeReportPage(db: Kysely<Schema>, actor: Identity, request: NativeReportRequest): Promise<NativeReportPage> {
  const {view,page} = request
  const uid = actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1]
  if (!uid || actor.pending || actor.provider !== 'voipmonitor' || actor.numberMask || !actor.nativeActions?.[view === 'sent' ? 'sentReports' : 'reportDefinitions'])
    throw createError({statusCode:403})
  const history = view === 'sent'
  const writable = !history && actor.nativeActions.reportRename
  // Metadata for optional writes can be unavailable on a read-only connection.
  // Keep the list usable. Each mutation checks its privileges again.
  const remove = !history && await canDeleteReports(db).catch(()=>false)
  const copy = !history && actor.nativeActions.reportCreate && await canCopyReports(db,actor.nativeActions.reportCreate.admin).catch(()=>false)
  const schedule = !history && actor.nativeActions.reportSchedule
  const output = !history && actor.nativeActions.reportOutput
  const preview = !history && actor.grants.includes('calls') && actor.nativeActions.reportPreview
  const mail=preview && actor.nativeActions.reportSend
  const allowed=mail ? smtpRecipients() : []
  const parameters = !history && actor.nativeActions.reportParameters
  const settings = !history && actor.nativeActions.reportSettings
  const sharing = !history && actor.nativeActions.reportSharing && await writableReportAccess(db)
    ? actor.nativeActions.reportSharing : undefined
  const fields = history
    ? sql`s.id, s.day, s.send_time as sentAt, s.subject, s.send_email as recipients
        ${actor.nativeActions.reportArchive ? sql`,(s.content is not null and length(s.content)>0) as archived` : sql``}`
    : sql`r.id, r.report_type as type, r.disable as disabled, r.private, r.timezone as zone,
        r.last_run_at as lastRun, r.report_last_days as days`
  // Both lists use the current parent ACL. Additional memberships never confer access.
  const result = await sql<NativeReportPage['rows'][number] & JobFilter & {
    mailTo?:string|null,mailGroup?:number|null,groupTo?:string|null,
    proxyHeader?:number|null,outputGroup?:string|null, outputMode?:string|null, attached?:number|null
  }>`
    select r.descr as name, ${fields} ${writable ? sql`, ${reportAccess(true,actor)} as editable` : sql``}
      ${!history && actor.nativeActions.reportPeriod ? sql`, r.report_whole_month as month, r.at_or_every as runMode` : sql``}
      ${remove ? sql`, (${scheduleEligible()} and ${reportAccess(true,actor)}
        ${actor.nativeActions.sentReports ? sql`` : sql`and not exists (select 1 from daily_reports_sended s where s.daily_reports_id=r.id)`}) as deletable` : sql``}
      ${copy ? sql`, (${scheduleEligible()} and ${reportAccess(true,actor)}
        ${actor.nativeActions.reportCreate?.admin ? sql`and r.owner_uid>0` : sql``}) as duplicable` : sql``}
      ${schedule ? sql`, (${scheduleEligible()} and ${reportAccess(true,actor)}) as schedulable` : sql``}
      ${preview ? sql`, (${previewEligible(preview,actor)}) as previewable,${sql.join(jobFilterColumns.map(key=>sql.ref('r.'+key)))}` : sql``}
      ${mail && allowed.length ? sql`,r.email mailTo,r.cb_email_groups_id mailGroup
        ${actor.nativeActions.reportExecution?.emailGroups ? sql`,(select e.email from cb_email_groups e where e.id=r.cb_email_groups_id) groupTo` : sql``}` : sql``}
      ${preview && actor.nativeActions.reportExecution?.proxy ? sql`,r.pmd_cdr_custom_headers_id as proxyHeader` : sql``}
      ${preview && actor.nativeActions.reportToggle ? sql`, (${reportAccess(true,actor)} and
        (r.owner_uid=u.id ${!actor.restricted && actor.grants.includes('users') && actor.grants.includes('groups')
          ? sql`or (${effectiveAdmin})` : sql``}) and coalesce(r.owner_uid_custom_login,0)=0)
        as toggleable` : sql``}
      ${output ? sql`, (${scheduleEligible()} and ${reportAccess(true,actor)}) as hasOutput
        ${output.summary ? sql`, r.cdr_sum_type as outputGroup` : sql``}
        ${output.interval ? sql`, r.at_or_every as outputMode` : sql``}
        ${output.columns.includes('cdr_report_in_attachment') ? sql`, r.cdr_report_in_attachment as attached` : sql``}` : sql``}
      ${parameters ? sql`, (${scheduleEligible()} and r.report_type in (${sql.join(parameters.types)})
        and ${reportAccess(true,actor)}) as hasParameters` : sql``}
      ${settings ? sql`, (coalesce(r.owner_uid_custom_login,0)=0 and coalesce(r.private,0) in (0,1)
        and ${settings.admin ? sql`${effectiveAdmin}` : sql`r.owner_uid=u.id`}
        and ${settings.transfer ? sql`coalesce(r.owner_uid,0)>=0` : sql`r.owner_uid>0`}) as configurable` : sql``}
      ${sharing ? sql`, (r.private=1 and r.owner_uid>0 and ${sharing==='admin'
        ? sql`${effectiveAdmin}`
        : sql`r.owner_uid=u.id and u.id_group>0`}) as shareable` : sql``}
    from daily_reports r
    join users u on u.id=${Number(uid)}
    ${history ? sql`join daily_reports_sended s on s.daily_reports_id=r.id` : sql``}
    where ${reportAccess(false,actor)}
    order by ${history ? sql`s.send_time desc, s.id desc` : sql`r.descr, r.id`}
    limit 31 offset ${(page-1)*30}`.execute(db)
  const rows = result.rows.slice(0,30)
  if (writable) for (const row of rows) row.editable = Number(row.editable) === 1
  if (remove) for (const row of rows) row.deletable = Number(row.deletable) === 1
  if (copy) for (const row of rows) row.duplicable = Number(row.duplicable) === 1
  if (schedule) for (const row of rows) row.schedulable = Number(row.schedulable) === 1
  if (history && actor.nativeActions.reportArchive) for (const row of rows) row.archived=Number(row.archived)===1
  const headers=preview && rows.some(r=>r.type===12 && Number(r.previewable)===1)
    ? (await nativeHeaderCatalog(db)).cdr : []
  const groups=preview ? await jobGroups(db,rows) : null
  if (groups) for (const row of rows) {
    row.previewable=Number(row.previewable)===1 && !!jobFilter(row,groups,'report')
    for (const key of jobFilterColumns) delete row[key]
    if (row.previewable && row.type===12) row.previewable=headers.some(h=>h.id===row.proxyHeader)
    delete row.proxyHeader
    if (row.previewable && [11,113,115].includes(Number(row.type))) row.previewable=await dailyChartTemplates(db,row.id,Number(row.type)).then(()=>true,()=>false)
    if(mail) {
      const delivery=deliveryPlan(row.mailTo??null,row.groupTo??null,allowed)
      if(!allowed.length) row.mailIssue='smtp'
      else if(!delivery.addresses.length || (row.mailGroup && !row.groupTo)) row.mailIssue='recipients'
      else if(delivery.partial) row.mailIssue='partial'
      delete row.mailTo
      delete row.mailGroup
      delete row.groupTo
    }
    row.sendable=row.previewable && !!actor.nativeActions.reportSend
    if (actor.nativeActions.reportToggle) row.toggleable=Number(row.toggleable)===1 && (row.disabled===0 || row.previewable && (![1,12].includes(Number(row.type)) || !!actor.nativeActions.reportExecution?.links))
  }
  if (output) for (const row of rows) {
    row.hasOutput = Number(row.hasOutput)===1 && outputOptions(output,Number(row.type),
      row.outputGroup ?? null,row.outputMode ?? null,row.attached ?? null).fields.length>0
    delete row.outputGroup
    delete row.outputMode
    delete row.attached
  }
  if (parameters) for (const row of rows) row.hasParameters = Number(row.hasParameters) === 1
  if (sharing) for (const row of rows) row.shareable = Number(row.shareable) === 1
  if (settings) for (const row of rows) row.configurable = Number(row.configurable) === 1
  return { page, more: result.rows.length > 30, rows }
}
