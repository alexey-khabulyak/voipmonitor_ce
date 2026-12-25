import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Identity } from '../../shared/access.ts'
import type { ReportCopy } from '../../shared/nativeReports.ts'
import { reportAccess, scheduleEligible } from './native-report-scope.ts'

// GUI 2026.9.2.901. Only definition fields are portable. Identity, access,
// delivery state and generated IDs are assigned separately.
const settings = `report_type report_last_days report_whole_month maximum_oldest_cdr_hour maximum_oldest_cdr_min data_table
  at_or_every at_hour at_min at_day_of_week at_day_of_month every_min every_interval_offset_min at_hour_of_day_from at_hour_of_day_to
  mos_lt mos_side mos_xr_avg_lt mos_xr_avg_side mos_xr_min_lt mos_xr_min_side mos_silence_avg_lt mos_silence_avg_side
  mos_silence_min_lt mos_silence_min_side mos_lqo_caller_lt mos_lqo_called_lt packets_lost_perc_gt packets_lost_side
  jitter_gt jitter_side delay_limit_ge delay_count_gt delay_side silence_gt silence_end_gt silence_side clipping_gt clipping_side
  cb_rtp_ip_groups_id rtp_ip duration_gt pdd_gt pdd_lt one_way without_stream cb_pmd_proxy_ip_groups_id pmd_proxy_ip
  pmd_mos_border_1 pmd_mos_border_2 pmd_cdr_custom_headers_id pmd_detail cdr_sum_type group_pref_type group_pref_by_filter
  cdr_sum_columns cdr_sum_sort_by cdr_sum_sort_dir cdr_sum_max_rows cc_aggreg_type cc_interval_type cc_interval_agregation
  cc_interval_count cc_interval_days_of_week chart_enable_shadow call_problems_type call_problems_charts call_problems_charts_width
  call_problems_charts_height call_problems_charts_scale call_problems_charts_3d call_problems_charts_3d_width
  call_problems_charts_3d_height call_problems_charts_3d_scale call_problems_charts_left_aligned call_problems_repeat_header
  send_pdf chart_pdf_image_format pdf_page_orientation cb_ip_groups_id ip cb_number_groups_id number cb_email_groups_id email
  cdr_report_in_attachment cdr_report_max_lines_in_body csv_attachment_format note disable_hyperlinks add_note2email send_if
  config_filter_cdr config_filter_message custom_columns_enable custom_columns_after_std custom_columns_config
  cdr_trends_comp_chart_config alerts_include_ids alerts_exclude_ids timezone`.split(/\s+/)
const assigned = ['descr','disable','owner_uid','owner_name','private','use_user_restriction']
const children = {
  daily_reports_charts: 'data_table description order_int previous_period chart_width chart_height enabled use_cache config_chart',
  daily_reports_cdr_trends_3d_charts: 'description order_int chart_width chart_height chart_scale enabled config_chart',
  daily_reports_telegram_chats: 'telegram_chats_id',
  daily_reports_users_groups: 'type user_id group_id',
}
const acl='daily_reports_users_groups'

type Column = {source:string, col:string, insertable:number}
function copyColumnsAvailable(rows:Column[], admin:boolean) {
  const columns = new Map(rows.map(c=>[c.source+'.'+c.col,Number(c.insertable)]))
  const canInsert=(table:string, fields:string[])=>fields.every(field=>columns.get(table+'.'+field)===1)
  return canInsert('daily_reports',[...settings,...assigned]) && columns.has('daily_reports.owner_uid_custom_login') &&
    (!admin || columns.has('users.name')) && Object.entries(children).every(([table,fields])=>
      table===acl && !admin || canInsert(table,['daily_reports_id',...fields.split(' ')]))
}

export async function canCopyReports(db:Kysely<Schema>, admin:boolean) {
  const tables=['users','groups','daily_reports',...Object.keys(children)]
  const {rows}=await sql<Column>`select c.table_name as source,c.column_name as col,
      find_in_set('insert',c.privileges)>0 as insertable
    from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
    where c.table_schema=database() and t.engine='InnoDB' and find_in_set('select',c.privileges)
      and c.table_name in (${sql.join(tables)})`.execute(db)
  return new Set(rows.map(r=>r.source)).size===tables.length && copyColumnsAvailable(rows,admin)
}

function fail(statusCode:403|409|503):never {
  throw createError({statusCode,statusMessage:'Report copy unavailable'})
}

export async function nativeReportCopy(db:Kysely<Schema>, actor:Identity, id:number, change?:ReportCopy) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const policy=actor.nativeActions?.reportCreate
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy ||
      (policy.admin && (actor.restricted || !actor.grants.includes('users') || !actor.grants.includes('groups')))) fail(403)
  try {
    if (!await canCopyReports(db,policy.admin)) fail(403)
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const lock=change ? sql`lock in share mode` : sql``
      const fields=settings.map(key=>sql.ref('r.'+key))
      const source=(await sql<{owner:number, ownerName:string|null, privacy:number|string, restrictions:number|string}>`
        select ${sql.join(fields)},r.descr,r.owner_uid,r.private,r.use_user_restriction,
          ${policy.admin ? sql`o.id` : sql`u.id`} as owner,
          ${policy.admin ? sql`o.name` : sql`u.username`} as ownerName,
          ${policy.privateOnly ? sql`1` : sql`coalesce(r.private,0)`} as privacy,
          ${policy.admin ? sql`coalesce(r.use_user_restriction,0)` : sql`1`} as restrictions
        from daily_reports r join users u on u.id=${uid} left join ${sql.table('groups')} g on g.id=u.id_group
        ${policy.admin ? sql`join users o on o.id=r.owner_uid` : sql``}
        where r.id=${id} and ${scheduleEligible()} and ${reportAccess(true,actor)}
          and coalesce(r.private,0) in (0,1) and coalesce(r.use_user_restriction,0) in (0,1)
          and coalesce(u.blocked,0)=0
          and ${profileAllows('can_reports_edit')}
          and (case when coalesce(u.id_group,0)=0 then u.create_only_private_reports else g.create_only_private_reports end)=${Number(policy.privateOnly)}
          ${policy.admin ? sql`and ${effectiveAdmin}` : sql``} ${lock}`.execute(trx)).rows[0]
      if (!source) fail(change ? 409 : 403)
      const digest=createHash('sha256').update(JSON.stringify([id,uid,policy,source]))
      const links=[]
      for (const [table,fields] of Object.entries(children)) {
        const columns=fields.split(' ').map(key=>sql.ref(key))
        const data=await sql`select ${sql.join(columns)} from ${sql.table(table)}
          where daily_reports_id=${id} ${lock}`.execute(trx)
        digest.update(JSON.stringify(data.rows.map(row=>JSON.stringify(row)).sort()))
        if (data.rows.length && (table!==acl || policy.admin && Number(source.privacy)===1)) links.push({table,columns,count:data.rows.length})
      }
      const revision=digest.digest('hex')
      if (!change) return {revision,private:Number(source.privacy)===1,keepAccess:links.some(link=>link.table===acl)}
      if (change.revision!==revision) fail(409)
      const inserted=await sql`insert into daily_reports (${sql.join([...settings,...assigned].map(key=>sql.ref(key)))})
        select ${sql.join(fields)},${change.name},1,${source.owner},${source.ownerName},${source.privacy},${source.restrictions}
        from daily_reports r where r.id=${id}`.execute(trx)
      const copy=Number(inserted.insertId)
      if (!Number.isSafeInteger(copy) || copy<=0 || inserted.numAffectedRows!==BigInt(1)) fail(409)
      for (const {table,columns,count} of links) {
        const result=await sql`insert into ${sql.table(table)} (daily_reports_id,${sql.join(columns)})
          select ${copy},${sql.join(columns)} from ${sql.table(table)} where daily_reports_id=${id}`.execute(trx)
        if (result.numAffectedRows!==BigInt(count)) fail(409)
      }
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
