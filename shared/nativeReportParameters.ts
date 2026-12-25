import { z } from 'zod'
import { comparisonPatch, type ComparisonEditor, type ComparisonPolicy } from './nativeReportComparison.ts'
import { chartOutput, chartOutputColumns, chartPatch, trendOutput, trendOutputColumns, trendPatch, type ChartList, type ChartPolicy } from './nativeReportCharts.ts'
import { validMember } from './directories.ts'
import { summaryActive, summaryColumns, summaryFields, summaryLayout, summarySelection, summarySortKeys,
  type SummaryCatalog } from './nativeReportSummary.ts'
import type { ReportPrincipal } from './nativeReports.ts'

export const delayLimits = [50,70,90,120,150,200,300] as const
const side = z.int().min(0).max(3)
const mos = z.number().min(0).max(5).nullable()
const count = z.int().min(0).max(2147483647).nullable()
const group = z.int().positive().max(2147483647).nullable()
const members = (kind:'number'|'ip',max=65535) => z.string().trim().min(1).max(max)
  .refine(text=>text.split(/,|\r?\n/).every(entry=>validMember(kind,entry.trim()))).nullable()
const rtp = z.strictObject({
  mos_lt:mos, mos_side:side,
  mos_xr_avg_lt:mos, mos_xr_avg_side:side, mos_xr_min_lt:mos, mos_xr_min_side:side,
  mos_silence_avg_lt:mos, mos_silence_avg_side:side, mos_silence_min_lt:mos, mos_silence_min_side:side,
  mos_lqo_caller_lt:mos, mos_lqo_called_lt:mos,
  packets_lost_perc_gt:z.number().min(0).max(100).multipleOf(0.01).nullable(), packets_lost_side:side,
  jitter_gt:z.number().min(0).max(2147483647).nullable(), jitter_side:side,
  delay_limit_ge:z.literal(delayLimits).nullable(), delay_count_gt:count, delay_side:side,
  silence_gt:z.int().min(0).max(100).nullable(), silence_end_gt:count, silence_side:side,
  clipping_gt:count, clipping_side:side,
  cb_rtp_ip_groups_id:group, rtp_ip:members('ip'), duration_gt:count, pdd_gt:count, pdd_lt:count,
  one_way:z.literal([0,1]), without_stream:z.literal([0,1]),
  cb_ip_groups_id:group, ip:members('ip'), cb_number_groups_id:group, number:members('number'),
})
const proxy = z.strictObject({
  cb_pmd_proxy_ip_groups_id:group,
  pmd_proxy_ip:members('ip',256),
  pmd_mos_border_1:mos.unwrap(),
  pmd_mos_border_2:mos.unwrap(),
  pmd_cdr_custom_headers_id:group.unwrap(),
  pmd_detail:z.literal([0,1]),
})
export const alertIds = z.string().min(1).max(65535).refine(text=>{
  const ids=text.split(',')
  return ids.every(id=>/^[1-9]\d{0,9}$/.test(id) && Number(id)<=2147483647) && new Set(ids).size===ids.length
}).nullable()
const alerts = z.strictObject({alerts_include_ids:alertIds, alerts_exclude_ids:alertIds})
export const alertColumns = alerts.keyof().options
export type AlertColumn = typeof alertColumns[number]
export type ReportAlerts = {options:ReportPrincipal[], unavailable:AlertColumn[]}
export const diagnosticTypes = {
  from_own_clients:'От своих клиентов',
  from_own_servers:'От своих серверов',
  from_public_trunks:'От публичных транков',
} as const
const chartDimension=z.int().min(1).max(32767).nullable()
const chartScale=z.number().min(0.2).max(4).nullable()
export const chartFlags=['call_problems_charts','call_problems_charts_3d','call_problems_charts_left_aligned','call_problems_repeat_header'] as const
const flag=z.literal([0,1])
const diagnostics=z.strictObject({
  call_problems_type:z.enum(Object.keys(diagnosticTypes)),
  call_problems_charts:flag, call_problems_charts_width:chartDimension, call_problems_charts_height:chartDimension,
  call_problems_charts_scale:chartScale,
  call_problems_charts_3d:flag, call_problems_charts_3d_width:chartDimension, call_problems_charts_3d_height:chartDimension,
  call_problems_charts_3d_scale:chartScale,
  call_problems_charts_left_aligned:flag, call_problems_repeat_header:flag,
})
export const diagnosticColumns=diagnostics.keyof().options
export function diagnosticActive(key:typeof diagnosticColumns[number], values:ParameterValues) {
  if (key==='call_problems_charts_left_aligned' || key==='call_problems_repeat_header')
    return values.call_problems_charts===1 || values.call_problems_charts_3d===1
  if (key==='call_problems_type' || key==='call_problems_charts' || key==='call_problems_charts_3d') return true
  return values[key.startsWith('call_problems_charts_3d_') ? 'call_problems_charts_3d' : 'call_problems_charts']===1
}
const traffic = z.strictObject({
  cc_aggreg_type:z.literal([0,1]),
  cc_interval_type:z.literal([1,2,3]),
  cc_interval_count:z.int().min(1).max(10080),
  cc_interval_agregation:z.int().min(0).max(100).nullable(),
  cc_interval_days_of_week:z.string().regex(/^[1-7](,[1-7]){0,6}$/)
    .refine(text=>new Set(text.split(',')).size===text.split(',').length).nullable(),
})
export const rtpColumns = rtp.keyof().options
export const trafficColumns = traffic.keyof().options
export const proxyColumns = proxy.keyof().options
export const parameterColumns = [...rtpColumns,...trafficColumns,...summaryColumns,...proxyColumns,...alertColumns,...diagnosticColumns,...chartOutputColumns]
export type ParameterColumn = typeof parameterColumns[number]
export function columnsForParameters(type:number):ParameterColumn[] {
  switch (type) {
    case 1:return rtpColumns
    case 11:return chartOutputColumns
    case 12:return proxyColumns
    case 14:return summaryColumns
    case 17:case 50:return trafficColumns
    case 113:case 115:return trendOutputColumns
    case 114:return alertColumns
    case 116:return diagnosticColumns
    default:return []
  }
}
export type ParameterValues = Partial<Record<ParameterColumn,number|string|null>>
export type ParameterPolicy = { columns:ParameterColumn[], writable:ParameterColumn[], types:number[],
  charts?:ChartPolicy, trends?:ChartPolicy, comparison?:ComparisonPolicy }
export type ReportParameters = {
  revision:string
  type:number
  values:ParameterValues
  fields:ParameterColumn[]
  charts?:ChartList
  comparison?:ComparisonEditor
  summary?:SummaryCatalog
  alerts?:ReportAlerts
  proxyHeaders?:ReportPrincipal[]
  ipGroups?:ReportPrincipal[]
  numberGroups?:ReportPrincipal[]
}
const revision=z.string().regex(/^[a-f0-9]{64}$/)
const changed=(values:ParameterValues)=>Object.keys(values).length>0
export const parameterChange=z.discriminatedUnion('type',[
  z.strictObject({type:z.literal(1),revision,patch:rtp.partial().refine(changed),confirmIncompleteDelay:z.boolean().optional()}),
  z.strictObject({type:z.literal(11),revision,patch:chartOutput.partial(),charts:z.array(chartPatch).min(1).optional()})
    .refine(body=>changed(body.patch) || !!body.charts),
  z.strictObject({type:z.literal(12),revision,patch:proxy.partial().refine(changed)}),
  z.strictObject({type:z.literal(14),revision,patch:summaryFields.partial().refine(changed)}),
  z.strictObject({type:z.literal([17,50]),revision,patch:traffic.partial().refine(changed)}),
  z.strictObject({type:z.literal(113),revision,patch:trendOutput.partial(),charts:z.array(trendPatch).min(1).optional()})
    .refine(body=>changed(body.patch) || !!body.charts),
  z.strictObject({type:z.literal(114),revision,patch:alerts.partial().refine(changed)}),
  z.strictObject({type:z.literal(115),revision,patch:trendOutput.partial(),comparison:comparisonPatch.optional()})
    .refine(body=>changed(body.patch) || !!body.comparison),
  z.strictObject({type:z.literal(116),revision,patch:diagnostics.partial().refine(changed)}),
])
export type ParameterChange=z.infer<typeof parameterChange>

// Require the corresponding sensor measurements before offering optional RTP criteria.
export const measurementColumns={
  mos_xr_avg:['a_mos_xr_mult10','b_mos_xr_mult10'],
  mos_xr_min:['a_mos_xr_min_mult10','b_mos_xr_min_mult10'],
  mos_silence_avg:['a_mos_silence_mult10','b_mos_silence_mult10'],
  mos_silence_min:['a_mos_silence_min_mult10','b_mos_silence_min_mult10'],
  mos_lqo:['a_mos_lqo_mult10','b_mos_lqo_mult10'],
  silence:['caller_silence','called_silence','caller_silence_end','called_silence_end'],
  clipping:['caller_clipping_div3','called_clipping_div3'],
}
export const usesRtpIp=(values:ParameterValues)=>rtpColumns.some(key=>key.endsWith('_side') && values[key]===3)
export const incompleteDelay=(v:ParameterValues)=>(v.delay_limit_ge!=null)!==(v.delay_count_gt!=null)

export function parameterPatch(type:number, before:ParameterValues, after:ParameterValues) {
  const keys=type===14 ? summaryActive(after.cdr_sum_type) : columnsForParameters(type)
  const hidden:ParameterColumn[]=[]
  if ((type===11 || type===113 || type===115) && !after.send_pdf) hidden.push('chart_pdf_image_format','pdf_page_orientation')
  if (type===116) hidden.push(...diagnosticColumns.filter(key=>!diagnosticActive(key,after)))
  if (type===1 && !usesRtpIp(after)) hidden.push('rtp_ip','cb_rtp_ip_groups_id')
  if (type===17 || type===50) hidden.push(after.cc_interval_type===3 ? 'cc_interval_agregation' : 'cc_interval_days_of_week')
  return Object.fromEntries(keys.filter(key=>!hidden.includes(key) && before[key]!==after[key]).map(key=>[key,after[key]]))
}

export function validParameters(type:number, v:ParameterValues) {
  if (type===11 || type===113 || type===115) return true
  if (type===116) return Object.hasOwn(diagnosticTypes,String(v.call_problems_type))
  if (type===114) return alertColumns.every(key=>alertIds.safeParse(v[key]).success)
  if (type===12) {
    return !!(v.cb_pmd_proxy_ip_groups_id || String(v.pmd_proxy_ip ?? '').trim()) &&
      !!v.pmd_cdr_custom_headers_id && v.pmd_mos_border_1!=null && v.pmd_mos_border_2!=null
  }
  if (type===14) {
    if (!v.cdr_sum_type) return false
    return !summaryLayout(v.cdr_sum_type).sort || !v.cdr_sum_sort_by ||
      summarySortKeys(summarySelection(v.cdr_sum_columns)).includes(String(v.cdr_sum_sort_by))
  }
  if (type!==1) return !!v.cc_interval_type && !!v.cc_interval_count
  if (usesRtpIp(v) && !v.cb_rtp_ip_groups_id && !String(v.rtp_ip ?? '').trim()) return false
  return v.pdd_gt==null || v.pdd_lt==null || Number(v.pdd_gt)<Number(v.pdd_lt)
}
