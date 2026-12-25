import { profileAllows } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Identity } from '../../shared/access.ts'
import type { ReportPrincipal } from '../../shared/nativeReports.ts'
import { alertColumns, alertIds, columnsForParameters, incompleteDelay, measurementColumns, parameterPatch, proxyColumns, rtpColumns, trafficColumns, validParameters,
  chartFlags, diagnosticColumns, type ParameterColumn, type ParameterValues, type ParameterChange, type ParameterPolicy, type ReportParameters,
} from '../../shared/nativeReportParameters.ts'
import { editableDisabledReport, reportAccess } from './native-report-scope.ts'
import { summaryColumns, summaryGroupLabels, summaryMetrics, summarySelection,
  type SummaryCatalog } from '../../shared/nativeReportSummary.ts'
import { nativeHeaderCatalog } from './native-header-rules.ts'
import { chartOutputColumns, trendOutputColumns, type ChartPolicy } from '../../shared/nativeReportCharts.ts'
import { readReportCharts, updateReportCharts } from './native-report-charts.ts'
import { comparisonEditor, editComparison, trendMetrics } from './native-report-comparison.ts'

export function parameterPolicy(has:(table:string, fields:string[])=>boolean, writable:(key:string)=>boolean,
  charts?:ChartPolicy, trends?:ChartPolicy):ParameterPolicy|undefined {
  const columns:ParameterColumn[]=[]
  const types:number[]=[]
  if (has('daily_reports',['mos_lt','mos_side','rtp_ip','cb_rtp_ip_groups_id','delay_limit_ge','delay_count_gt'])) {
    const available=rtpColumns.filter(key=>has('daily_reports',[key]) && Object.entries(measurementColumns)
      .every(([prefix,names])=>!key.startsWith(prefix+'_') || has('cdr',names)))
    if (available.some(writable)) {
      columns.push(...available)
      types.push(1)
    }
  }
  if (has('daily_reports',proxyColumns) && proxyColumns.some(writable)) {
    columns.push(...proxyColumns)
    types.push(12)
  }
  if (has('daily_reports',summaryColumns) && summaryColumns.some(writable)) {
    columns.push(...summaryColumns)
    types.push(14)
  }
  if (has('daily_reports',trafficColumns) && trafficColumns.some(writable)) {
    columns.push(...trafficColumns)
    types.push(17,50)
  }
  if (has('daily_reports',alertColumns) && alertColumns.some(writable) &&
      has('alerts',['id','descr','private','owner_uid','owner_uid_custom_login']) &&
      has('alerts_users_groups',['alerts_id','type','user_id','group_id']) &&
      ['users','groups'].every(t=>has(t,['can_alerts_edit']))) {
    columns.push(...alertColumns)
    types.push(114)
  }
  if (has('daily_reports',diagnosticColumns) && diagnosticColumns.some(writable)) {
    columns.push(...diagnosticColumns)
    types.push(116)
  }
  if (has('daily_reports',chartOutputColumns) && (chartOutputColumns.some(writable) || charts?.fields.length)) {
    columns.push(...chartOutputColumns)
    types.push(11)
  }
  if (has('daily_reports',[...trendOutputColumns,'at_or_every']) && has('cdr_stat_values',['from_time']) &&
      (trendOutputColumns.some(writable) || trends?.fields.length)) {
    columns.push(...trendOutputColumns.filter(key=>!columns.includes(key)))
    types.push(113)
  }
  const config='cdr_trends_comp_chart_config'
  if (has('daily_reports',[...trendOutputColumns,config]) && has('cdr_stat_values',['from_time']) &&
      (trendOutputColumns.some(writable) || writable(config))) {
    columns.push(...trendOutputColumns.filter(key=>!columns.includes(key)))
    types.push(115)
  }
  if (types.length) return {types,columns,writable:columns.filter(writable),
    ...(types.includes(115) ? {comparison:{writable:writable(config),destination:has('cdr_stat_values_dst',['from_time'])}} : {}),
    ...(types.includes(11) && charts ? {charts} : {}),...(types.includes(113) && trends ? {trends} : {})}
}

export function scopeParameters(policy:ParameterPolicy|undefined, canSelectAlerts:boolean) {
  if (!policy?.types.includes(114) || canSelectAlerts) return policy
  const types=policy.types.filter(t=>t!==114)
  const keep=(key:ParameterColumn)=>!alertColumns.some(col=>col===key)
  if (types.length) return {...policy,types,columns:policy.columns.filter(keep),writable:policy.writable.filter(keep)}
}

function visibleList(value:ParameterValues[ParameterColumn], options:Set<number>) {
  return alertIds.safeParse(value).success && (!value || String(value).split(',').every(id=>options.has(Number(id))))
}

export function alertCatalog(values:ParameterValues, fields:ParameterColumn[], options:ReportPrincipal[]) {
  const ids=new Set(options.map(o=>o.id))
  const unavailable=alertColumns.filter(key=>!visibleList(values[key],ids))
  // Never send a partial list: saving it would silently remove private references.
  for (const key of unavailable) values[key]=null
  return {alerts:{options,unavailable},fields:fields.filter(key=>options.length && !unavailable.some(k=>k===key))}
}

function fail(statusCode:400|403|409|503):never {
  throw createError({statusCode,statusMessage:'Report parameters unavailable'})
}

async function summaryCatalog(db:Kysely<Schema>, actor:Identity, headers:SummaryCatalog['headers']):Promise<SummaryCatalog> {
  const {rows}=await sql<{source:string,col:string}>`select table_name as source,column_name as col
    from information_schema.columns where table_schema=database() and find_in_set('select',privileges)
      and (table_name='cdr' or (table_name='cdr_next' and column_name='hold')
        or (table_name='billing' and column_name='id'))`.execute(db)
  const columns=new Set(rows.filter(row=>row.source!=='billing').map(row=>row.col))
  const billing=rows.some(row=>row.source==='billing') && columns.has('price_operator_mult1000000') &&
    columns.has('price_customer_mult1000000') && (await sql`select id from billing limit 1`.execute(db)).rows.length>0
  const metrics=summaryMetrics(key=>columns.has(key),!actor.nativeActions?.noRtp,billing)
  return {headers,metrics}
}

export function parameterEdits(before:ReportParameters, change:ParameterChange) {
  if (change.revision!==before.revision || change.type!==before.type) fail(409)
  const {type,values,fields}=before
  const next={...values,...change.patch}
  const keys=Object.keys(change.patch) as ParameterColumn[]
  if (keys.some(key=>!fields.includes(key))) fail(403)
  if (change.type===114) {
    const ids=new Set(before.alerts?.options.map(o=>o.id))
    for (const key of alertColumns) {
      if (Object.hasOwn(change.patch,key) && (!ids.size || before.alerts?.unavailable.includes(key) ||
          !visibleList(change.patch[key],ids))) fail(403)
    }
  }
  const patch=parameterPatch(type,values,next)
  if (keys.some(key=>!Object.hasOwn(patch,key)) || !validParameters(type,next)) fail(400)
  if (change.type===12) {
    const {cb_pmd_proxy_ip_groups_id:group,pmd_cdr_custom_headers_id:header}=change.patch
    if (group && !before.ipGroups?.some(g=>g.id===group)) fail(403)
    if (header && !before.proxyHeaders?.some(h=>h.id===header)) fail(403)
  }
  if (change.type===14) {
    const catalog=before.summary
    if (!catalog) fail(403)
    const group=change.patch.cdr_sum_type
    if (group && !Object.hasOwn(summaryGroupLabels,group) && !catalog.headers.some(h=>h.key===group)) fail(403)
    if (Object.hasOwn(change.patch,'cdr_sum_columns')) {
      // Older definitions may include measurements unavailable to this profile.
      // Never discard those when editing another property.
      const all=[...summarySelection(values.cdr_sum_columns),...summarySelection(next.cdr_sum_columns)]
      if (all.some(key=>!catalog.metrics.includes(key))) fail(403)
    }
    const sort=change.patch.cdr_sum_sort_by
    if (sort && sort!=='cnt_all' && !catalog.metrics.includes(sort)) fail(403)
  }
  if (change.type===1) {
    if (incompleteDelay(next) && !change.confirmIncompleteDelay) fail(400)
    for (const key of ['cb_ip_groups_id','cb_rtp_ip_groups_id','cb_number_groups_id'] as const) {
      const groups=key==='cb_number_groups_id' ? before.numberGroups : before.ipGroups
      if (change.patch[key] && !groups?.some(g=>g.id===change.patch[key])) fail(403)
    }
  }
  return keys.map(key=>({key,value:next[key]}))
}

export async function nativeReportParameters(db:Kysely<Schema>, actor:Identity, id:number, change?:ParameterChange) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const policy=actor.nativeActions?.reportParameters
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy?.types.length) fail(403)
  const allowed=sql`${editableDisabledReport(id,uid,actor)} and r.report_type in (${sql.join(policy.types)})`
  const books=actor.restricted ? undefined : actor.nativeActions.codebooks
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const lock=change && (change.type===115 || Object.keys(change.patch).length) ? sql`for update` : change ? sql`lock in share mode` : sql``
      const row=(await sql<ParameterValues & {report_type:number,owner_uid:number|null,private:number|null,at_or_every?:string|null,config?:string|null}>`
        select r.report_type,r.owner_uid,r.private,${sql.join(policy.columns.map(k=>sql.ref('r.'+k)))}
        ${policy.types.includes(113) ? sql`,r.at_or_every` : sql``}
        ${policy.comparison ? sql`,if(r.report_type=115,r.cdr_trends_comp_chart_config,null) as config` : sql``}
        from daily_reports r where ${allowed} ${lock}`.execute(trx)).rows[0]
      if (!row) fail(403)
      const type=row.report_type
      const groups=async(kind:'ip'|'number')=>{
        if ((type!==1 && !(type===12 && kind==='ip')) || !books?.includes(kind)) return
        return (await sql<ReportPrincipal>`select id,descr as name from ${sql.table('cb_'+kind+'_groups')}
          where id>0 order by descr,id ${change ? sql`lock in share mode` : sql``}`.execute(trx)).rows
      }
      const ipGroups=await groups('ip')
      const numberGroups=await groups('number')
      const values:ParameterValues={}
      const fields:ParameterColumn[]=[]
      const headers=(type===12 || type===14) && actor.grants.includes('calls') && !actor.restricted && !actor.nativeActions?.simpleCdr
        ? (await nativeHeaderCatalog(trx,!!change)).cdr : []
      const summary=type===14 ? await summaryCatalog(trx,actor,headers.map(({key,name})=>({key,name}))) : undefined
      // Unlike summary groupings, Proxy MOS Degradation stores a numeric reference.
      const proxyHeaders=type===12 ? headers.map(({id,name})=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name)) : undefined
      for (const key of columnsForParameters(type)) {
        if (!policy.columns.includes(key)) continue
        const value=row[key]
        if (key.endsWith('_side') || ['group_pref_by_filter','one_way','without_stream','cc_aggreg_type','pmd_detail',
          'chart_enable_shadow','send_pdf','pdf_page_orientation',...chartFlags].includes(key))
          values[key]=Number(value ?? 0)
        else if (key.endsWith('_groups_id') || key==='pmd_cdr_custom_headers_id') values[key]=Number(value) || null
        // MySQL FLOAT values such as 3.7 arrive as 3.700000047683716.
        // Round only the editor view, keeping the raw row in the revision.
        else if (value!=null && ((key.startsWith('mos_') && key.endsWith('_lt')) || key.startsWith('pmd_mos_border_') || key.endsWith('_scale')))
          values[key]=Number(Number(value).toPrecision(7))
        else if (key==='packets_lost_perc_gt' && value!=null) values[key]=Number(value)
        else values[key]=value==='' ? null : value
        if (!policy.writable.includes(key) || (key.endsWith('_ip_groups_id') && !ipGroups) ||
          (key==='pmd_cdr_custom_headers_id' && !proxyHeaders?.length) ||
          (key==='cb_number_groups_id' && !numberGroups)) continue
        fields.push(key)
      }
      const catalog=type===114 ? alertCatalog(values,fields,(await sql<ReportPrincipal>`
        select r.id,coalesce(r.descr,'') as name from alerts r
        join users u on u.id=${uid} left join ${sql.table('groups')} g on g.id=u.id_group
        where r.id>0 and coalesce(r.owner_uid_custom_login,0)=0 and coalesce(u.blocked,0)=0
          and ${profileAllows('can_alerts_edit')}
          and ${reportAccess(false,actor,'alerts')}
        order by r.descr,r.id ${change ? sql`lock in share mode` : sql``}`.execute(trx)).rows) : undefined
      const layout=type===113 ? policy.trends : policy.charts
      const chartData=(type===11 || type===113) && layout
        ? await readReportCharts(trx,id,!!change && !!layout.fields.length,layout,type,type===113 ? row.at_or_every : undefined) : undefined
      const comparison=type===115 && policy.comparison
        ? comparisonEditor(row.config ?? null,policy.comparison,await trendMetrics(trx,!actor.nativeActions?.noRtp)) : undefined
      const revision=createHash('sha256').update(JSON.stringify([id,uid,row,fields,ipGroups,numberGroups,summary,proxyHeaders,catalog,chartData,comparison])).digest('hex')
      const data:ReportParameters={revision,type,values,fields,ipGroups,numberGroups,summary,proxyHeaders,...catalog,charts:chartData?.charts,comparison}
      if (!change) return data
      const edits=parameterEdits(data,change)
      if ((change.type===11 || change.type===113) && change.charts)
        await updateReportCharts(trx,id,allowed,data.charts,change.charts,change.type,chartData?.tokens)
      const assignments=edits.map(({key,value})=>sql`${sql.ref(key)}=${value}`)
      if (change.type===115 && change.comparison) {
        const updated=editComparison(row.config ?? null,comparison,change.comparison)
        assignments.push(sql`cdr_trends_comp_chart_config=${updated}`)
      }
      if (!assignments.length) return {ok:true}
      const result=await sql`update daily_reports as r set ${sql.join(assignments)} where ${allowed}`.execute(trx)
      if (result.numAffectedRows!==BigInt(1)) fail(409)
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
