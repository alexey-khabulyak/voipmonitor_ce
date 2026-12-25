import { z } from 'zod'

const flag = z.union([z.literal(0),z.literal(1)])
const numberField = (max:number)=>z.number().int().min(0).max(max).nullable()
// The reference GUI uses utf8mb3 TEXT. Keep line breaks, but don't introduce markup.
const note = z.string().min(1).max(65535).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>\ud800-\udfff]+$/)
  .refine(text=>new TextEncoder().encode(text).length<=65535).nullable()
const output = z.strictObject({
  note, add_note2email:flag, disable_hyperlinks:flag,
  send_if:z.number().int().min(0).max(2),
  cdr_report_in_attachment:flag,
  csv_attachment_format:z.enum(['csv_plain','csv_zip','ods']).nullable(),
  cdr_report_max_lines_in_body:numberField(2147483647),
  maximum_oldest_cdr_hour:numberField(168),
  maximum_oldest_cdr_min:numberField(60),
})
export const outputColumns = output.keyof().options
export const outputChange = z.strictObject({
  revision:z.string().regex(/^[a-f0-9]{64}$/),
  patch:output.partial().refine(value=>Object.keys(value).length>0),
})
export type OutputChange = z.infer<typeof outputChange>
export type OutputValues = Partial<z.infer<typeof output>>
export type OutputColumn = keyof OutputValues
export type OutputPolicy = {columns:OutputColumn[], fields:OutputColumn[], summary:boolean, interval:boolean}
export type ReportOutput = {revision:string,type:number,values:OutputValues,fields:OutputColumn[]}

export function outputOptions(policy:OutputPolicy,type:number,group:string|null,mode:string|null,attached:number|null) {
  const summary=type===14 && policy.summary && group!=='number_of_calls'
  const detail=type===1 || type===12
  const attachment=detail || summary || type===17 || type===50
  const columns=policy.columns.filter(key=>{
    switch (key) {
      case 'send_if': return [1,12,14,17,50,116].includes(type)
      case 'cdr_report_in_attachment': return attachment
      case 'csv_attachment_format': return attachment && policy.columns.includes('cdr_report_in_attachment')
      case 'cdr_report_max_lines_in_body': return detail || (summary && !['by_minutes','by_hours','by_days'].includes(group ?? ''))
      case 'maximum_oldest_cdr_hour':
      case 'maximum_oldest_cdr_min': return policy.interval && mode==='every' && (detail || type===14)
      default: return true
    }
  })
  const fields=policy.fields.filter(key=>columns.includes(key) && (key!=='csv_attachment_format' ||
    attached===1 || policy.fields.includes('cdr_report_in_attachment')))
  return {columns,fields}
}

export function outputPatch(before:OutputValues,next:OutputValues):OutputValues {
  return Object.fromEntries(outputColumns.filter(key=>before[key]!==next[key] &&
    (key!=='csv_attachment_format' || next.cdr_report_in_attachment===1)).map(key=>[key,next[key]]))
}
