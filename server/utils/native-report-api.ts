import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import type { SummaryParams } from './web-api.ts'
import { metricDecimals, metricHeadings, type PreviewMetric, type ReportPreview } from '../../shared/nativeReportPreview.ts'
import { nativeReportPreview } from './native-report-preview.ts'
import { reportAccess } from './native-report-scope.ts'
import { tableDocument } from './summary-document.ts'
import { csvText } from '../../shared/csvText.ts'

// HTTP API 2 reportSummary for the stock database. GUI 2026.9.2 looks a "CDR Summary" daily report up by its
// Description, runs it for the given period and returns a ';' separated table. Headings below are the ones it sent.
const groupHeadings:Record<ReportPreview['group'],string>={
  sipcallerip:'sip caller IP / host name',sipcalledip:'sip called IP / host name',
  caller:'caller number',called:'called number',
  caller_number_domain:'caller number',called_number_domain:'called number',
  a_ua:'user agent - caller',b_ua:'user agent - called',lastSIPresponse:'SIP response',
  by_minutes:'minute',by_hours:'hour',by_days:'day',
}
const stockHeadings:Partial<Record<PreviewMetric,string>>={
  total_perc:'%',duration_all:'∑ minutes',asr_all:'ASR',acd_all:'ACD',mos_all:'MOS',response_time_100_all:'100 Trying delay',
}

export function summaryApiTable(report:ReportPreview) {
  const domain=report.group==='caller_number_domain' || report.group==='called_number_domain'
  const headings=[groupHeadings[report.group],...domain ? ['domain'] : [],'total CDR',
    ...report.metrics.map(key=>stockHeadings[key] ?? metricHeadings[key])]
  const lines=report.rows.map(row=>[row.label,...domain ? [row.domain ?? ''] : [],String(row.count),
    ...report.metrics.map(key=>row[key]?.toFixed(metricDecimals[key]) ?? '')])
  return {headings,lines}
}

// The original sends "sep=;", then the headings and one line per row, with LF endings and no quoting.
// A value that would break the line is quoted here.
function cell(input:string) {
  const value=csvText(input)
  return /[;"\r\n]/.test(value) ? '"'+value.replaceAll('"','""')+'"' : value
}
export function summaryCsv(table:{headings:string[],lines:string[][]}) {
  return 'sep=;\n'+[table.headings,...table.lines].map(line=>line.map(cell).join(';')).join('\n')+'\n'
}
// One object per row, keyed by the headings, all values as strings, as in the original.
export function summaryJson(table:{headings:string[],lines:string[][]}) {
  return table.lines.map(line=>Object.fromEntries(table.headings.map((heading,i)=>[heading,line[i] ?? ''])))
}
// A date without a time ends its day: the original showed "2026-12-24 00:00:00 - 2026-12-25 23:59:59".
export function summaryRange(params:Pick<SummaryParams,'datetime_from'|'datetime_to'|'dateOnlyTo'>) {
  const from=params.datetime_from
  const through=params.dateOnlyTo ? params.datetime_to.slice(0,10)+' 23:59:59' : params.datetime_to
  // Compare wall-clock dates before applying the report zone. The stock API
  // includes the last second, while the local endpoint uses an exclusive end.
  const wallMs=(time:string)=>Date.parse(time.replace(' ','T')+'Z')
  const span=wallMs(through)+1000-wallMs(from)
  if(!Number.isFinite(span) || span<=0 || span>31*86400000) throw createError({statusCode:400})
  return {from,through}
}

export async function nativeReportSummary(db:Kysely<Schema>,actor:ServerIdentity,params:SummaryParams) {
  const fail=(statusCode:number,message:string):never=>{
    throw createError({statusCode,statusMessage:params.verbose ? message : undefined})
  }
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  if(!uid || actor.provider!=='voipmonitor') fail(403,'Report API unavailable')
  const range=summaryRange(params)
  let found:{id:number,disable:number|null}[]=[]
  try {
    found=(await sql<{id:number,disable:number|null}>`select r.id,r.disable from daily_reports r join users u on u.id=${uid}
      where r.descr=${params.report_name} and r.report_type=14 and coalesce(u.blocked,0)=0 and ${reportAccess(false,actor)}
      order by r.id limit 2`.execute(db)).rows
  } catch { fail(503,'Report storage unavailable') }
  if(!found.length) fail(404,'no match cdr summary report')
  if(found.length>1) fail(409,'more than one cdr summary report with this description')
  const report=found[0]!
  if(report.disable && !params.force) fail(409,'report is disabled')
  let preview:ReportPreview
  try {
    preview=await nativeReportPreview(db,actor,report.id,Date.now(),true,range)
  } catch(error) {
    const status=isError(error) ? error.statusCode : 503
    return fail(status,status===403 ? 'report is not available to this user' : status===422 ? 'report settings or period are not supported' : 'report query unavailable')
  }
  const table=summaryApiTable(preview)
  if(params.json) return {format:'json' as const,body:summaryJson(table)}
  if(!params.html && !params.png && !params.pdf)
    return {format:'csv' as const,contentType:'text/csv; charset=utf-8',body:summaryCsv(table)}
  if(params.png && table.lines.length>250) fail(413,'Narrow the report period')
  const period=preview.from+' - '+preview.through+' ('+preview.zone+')'
  return tableDocument(params.html ? 'html' : params.png ? 'png' : 'pdf','report '+params.report_name,period,table)
}
