import { z } from 'zod'

export const nativeReportRequest = z.strictObject({
  view: z.enum(['definitions', 'sent']),
  page: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).default(1),
})
// The standard description is UTF-8 TEXT. Keep edits single-line and safe
// for the original GUI's grid when switching back.
const reportName = z.string().trim().min(1).max(255).regex(/^[\p{L}\p{M}\p{N} .,:()_+%#@/\-]+$/u)
  .refine(text => !/[\uD800-\uDFFF]/.test(text))

export const nativeReportCreate = z.strictObject({
  name: reportName,
  email: z.email().max(254),
  days: z.number().int().min(1).max(365),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  private: z.boolean(),
  useRestrictions: z.boolean(),
})
export type NativeReportCreate = z.infer<typeof nativeReportCreate>
export const nativeReportRename = z.strictObject({
  id: z.number().int().positive().max(2147483647),
  previous: z.string().max(65535).nullable(),
  name: reportName,
})
export type NativeReportRename = z.infer<typeof nativeReportRename>
const reportId = z.number().int().positive().max(2147483647)
export const reportAccessQuery = z.strictObject({
  id: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(reportId),
})
export const reportCopy = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  name: reportName,
})
export type ReportCopy = z.infer<typeof reportCopy>
export type ReportCopyPreview = {revision:string, private:boolean, keepAccess:boolean}
export const reportDelete = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  deliveries: z.number().int().min(0).max(2147483647),
})
export type ReportDelete = z.infer<typeof reportDelete>
export type ReportDeletePreview = ReportDelete & {name:string|null}
const reportGrant = z.strictObject({
  type: z.enum(['user_r','user_w','group_r','group_w']),
  id: reportId,
})
export type ReportGrant = z.infer<typeof reportGrant>
export const grantKey = (grant:ReportGrant) => grant.type + ':' + grant.id
export const reportAccessChange = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  grants: z.array(reportGrant).max(4000).refine(rows=>new Set(rows.map(grantKey)).size===rows.length),
})
export type ReportAccessChange = z.infer<typeof reportAccessChange>
export type ReportPrincipal = {id:number, name:string}
export const reportSettingsChange = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  owner: reportId.optional(),
  private: z.boolean().optional(),
}).refine(value=>value.owner!==undefined || value.private!==undefined)
export type ReportSettingsChange = z.infer<typeof reportSettingsChange>
export type ReportSettings = {
  revision:string
  owner:number|null
  private:boolean
  canSetPrivate:boolean
  users?:ReportPrincipal[]
}
export type ReportAccess = ReportAccessChange & {users:ReportPrincipal[], groups?:ReportPrincipal[]}
export type NativeReportRequest = z.infer<typeof nativeReportRequest>
export type NativeReportView = NativeReportRequest['view']
export type NativeReportPage = {
  page: number
  more: boolean
  rows: {id:number, name:string|null, editable?:boolean, shareable?:boolean, configurable?:boolean, schedulable?:boolean, duplicable?:boolean, deletable?:boolean, hasParameters?:boolean, hasOutput?:boolean, previewable?:boolean, archived?:boolean, sendable?:boolean, toggleable?:boolean,
    month?:'current'|'previous'|null, runMode?:string|null, type?:number|null, disabled?:number|null, private?:number|null,
    mailIssue?:'smtp'|'recipients'|'partial',zone?:string|null, lastRun?:string|null, days?:number|null,
    day?:string|null, sentAt?:string|null, subject?:string|null, recipients?:string|null}[]
}

export const reportTypeNames: Record<number,string> = {
  1:'RTP', 11:'Графики', 12:'Снижение MOS на прокси', 14:'Сводка CDR', 17:'Одновременные звонки',
  50:'CPS', 113:'Тренды CDR · 3D', 114:'Статистика оповещений', 115:'Тренды CDR · сравнение', 116:'Диагностика звонков',
}
