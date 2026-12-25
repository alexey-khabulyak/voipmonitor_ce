import { z } from 'zod'
import type { ReportPrincipal } from './nativeReports.ts'

const hour = z.int().min(0).max(23)
const email = z.email().max(254)
const addresses = z.string().max(65535).refine(text =>
  text.split(/[,;\n]/).every(part => !part.trim() || email.safeParse(part.trim()).success) &&
  !/^[,;\s]+$/.test(text) && !/[^\x20-\x7e\r\n\t]/.test(text))
const scheduleFields = z.strictObject({
  at_or_every: z.enum(['at','every']),
  at_hour: hour,
  at_min: z.int().min(0).max(59),
  every_min: z.int().min(1).max(1440),
  every_interval_offset_min: z.int().min(0).max(120).nullable(),
  at_hour_of_day_from: hour.nullable(),
  at_hour_of_day_to: hour.nullable(),
  at_day_of_week: z.string().regex(/^[1-7](,[1-7]){0,6}$/)
    .refine(text=>new Set(text.split(',')).size===text.split(',').length).nullable(),
  at_day_of_month: z.int().min(1).max(31).nullable(),
  report_last_days: z.int().min(1).max(365),
  report_whole_month: z.enum(['current','previous']).nullable(),
  timezone: z.string().max(200).refine(zone=>{
    try { new Intl.DateTimeFormat('en',{timeZone:zone}); return true } catch { return false }
  }).nullable(),
  email: addresses.nullable(),
  cb_email_groups_id: z.int().positive().max(2147483647).nullable(),
})
export const scheduleColumns = scheduleFields.keyof().options
export type ScheduleColumn = typeof scheduleColumns[number]
export type ScheduleValues = { [K in ScheduleColumn]:z.infer<typeof scheduleFields>[K] | null }
export const scheduleChange = z.strictObject({
  revision:z.string().regex(/^[a-f0-9]{64}$/),
  patch:scheduleFields.partial().refine(fields=>Object.keys(fields).length>0),
})
export type ScheduleChange = z.infer<typeof scheduleChange>
export type SchedulePermissions = { fields:ScheduleColumn[], groups:boolean }
export type ReportSchedule = {
  revision:string
  type:number
  values:ScheduleValues
  fields:ScheduleColumn[]
  groups:ReportPrincipal[]
}

export function scheduleOptions(type:number, values:ScheduleValues) {
  const interval=[1,11,14,113,114,115].includes(type)
  const every=interval && values.at_or_every==='every'
  return {interval,every,offset:every && type!==114,period:!every && [1,12,14,114].includes(type)}
}

// Keep inactive settings intact when switching between time and interval.
export function schedulePatch(type:number, previous:ScheduleValues, next:ScheduleValues) {
  const mode=scheduleOptions(type,next)
  const active:ScheduleColumn[]=['timezone','at_day_of_week','at_day_of_month','email','cb_email_groups_id']
  if (mode.interval) active.push('at_or_every')
  if (mode.every) active.push('every_min','at_hour_of_day_from','at_hour_of_day_to')
  else active.push('at_hour','at_min')
  if (mode.offset) active.push('every_interval_offset_min')
  if (mode.period) {
    active.push('report_whole_month')
    if (!next.report_whole_month) active.push('report_last_days')
  }
  return Object.fromEntries(active.filter(key=>previous[key]!==next[key]).map(key=>[key,next[key]]))
}

export function validSchedule(type:number, values:ScheduleValues) {
  const mode=scheduleOptions(type,values)
  if (values.at_day_of_month && values.at_day_of_week) return false
  if (!values.email?.trim() && !values.cb_email_groups_id) return false
  if (mode.period && !values.report_whole_month && !scheduleFields.shape.report_last_days.safeParse(values.report_last_days).success) return false
  return mode.every ? scheduleFields.shape.every_min.safeParse(values.every_min).success :
    hour.safeParse(values.at_hour).success && scheduleFields.shape.at_min.safeParse(values.at_min).success
}
