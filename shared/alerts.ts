import { z } from 'zod'
import { sipClassFilter } from './cdrTemplates.ts'
import { mailFields, type MailDelivery } from './mail.ts'
import { rtpSides } from './rtp.ts'

export const alertMetrics = {
  fraudDestination:'Антифрод · страна назначения', fraudSequential:'Антифрод · звонки на один номер',
  fraudCdrCountry:'Антифрод · смена страны IP в CDR', fraudRegisterCountry:'Антифрод · смена страны IP в REGISTER',
  fraudQuota:'Антифрод · расходы одного абонента',
  calls: 'Звонки', asr: 'ASR, %', acd: 'ACD, с', pdd: 'PDD, с',
  mos: 'MOS', loss: 'Потери, %', jitter: 'Джиттер, мс',
}
export const comparisons = { gt: '>', gte: '≥', lt: '<', lte: '≤' }
const alertWindows = [1, 5, 10, 15, 30, 60] as const
const commonWindows = alertWindows.filter(n => n !== 10)
export function windowsForMetric(metric: string): readonly (typeof alertWindows)[number][] {
  return metric === 'fraudSequential' ? alertWindows : commonWindows
}
export const maxAlertRules = 20
export const alertRule = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u),
  enabled: z.boolean(),
  ...mailFields,
  metric: z.enum(Object.keys(alertMetrics) as (keyof typeof alertMetrics)[]),
  countryPrefixes:z.string().trim().max(256).regex(/^[1-9]\d{0,6}(?: *, *[1-9]\d{0,6})*$/).optional(),
  destination:z.string().trim().regex(/^\+?\d{1,40}$/).optional(),
  trustedCountries:z.string().trim().toUpperCase().regex(/^[A-Z]{2}(?: *, *[A-Z]{2}){0,63}$/).max(320).optional(),
  countryNumber:z.string().trim().regex(/^\+?\d{1,40}$/).optional(),
  countryIp:z.ipv4().optional(),
  currencyId:z.int().min(0).max(65535).optional(),
  side: z.enum(rtpSides),
  comparison: z.enum(Object.keys(comparisons) as (keyof typeof comparisons)[]),
  threshold: z.number().min(0).max(10000000).multipleOf(0.001),
  minutes: z.literal(alertWindows),
  minimum: z.int().min(1).max(1000000),
  sip: sipClassFilter,
  exclude: z.string().trim().max(80).regex(/^(?:[1-6]\d{2}(?: *, *[1-6]\d{2}){0,11})?$/),
}).refine(r=>windowsForMetric(r.metric).includes(r.minutes))
  .refine(r=>(r.metric==='fraudDestination')===!!r.countryPrefixes &&
  (r.metric==='fraudQuota')===(r.currencyId!=null) && (!r.destination||r.metric==='fraudSequential'))
  .refine(r=>isCountryAlert(r.metric) || !(r.trustedCountries || r.countryNumber || r.countryIp))
  .refine(r=>r.metric!=='fraudRegisterCountry' || (r.sip==='all' && !r.exclude && r.side==='rtpA'))
  .refine(r => ['calls','fraudDestination','fraudSequential','fraudCdrCountry','fraudRegisterCountry'].includes(r.metric) ? Number.isInteger(r.threshold)
  : r.metric === 'mos' ? r.threshold <= 5
    : r.metric === 'asr' || r.metric === 'loss' ? r.threshold <= 100 : true)
export type AlertRule = z.infer<typeof alertRule>
export const alertChange = z.strictObject({
  revision: z.int().nonnegative(), id: z.uuid().optional(), rule: alertRule.nullable(),
}).refine(c => c.id || c.rule)
export type AlertChange = z.infer<typeof alertChange>
export type Measurement = { value: number | null, samples: number }
export type AlertReading = Measurement & { end: number, status: 'alarm' | 'normal' | 'insufficient' | 'failed' }
export type AlertEntry = { id: string, rule: AlertRule, activeSince: number | null, reading: AlertReading | null }
export type AlertEvent = AlertEntry & { deliveries?: MailDelivery[], at: number, kind: 'trigger' | 'recovery' | 'disabled' | 'deleted' | 'edited' }
export type AlertState = { revision: number, version: number, entries: AlertEntry[], events: AlertEvent[] }

export function removableAlert(event:AlertEvent,cutoff:number) {
  return event.at<cutoff && !event.deliveries?.some(item=>!item.cancelled &&
    (item.next!=null || !item.attempts.length || item.attempts.at(-1)?.status==='sending'))
}

export function isCountryAlert(metric:string) {
  return metric==='fraudCdrCountry' || metric==='fraudRegisterCountry'
}

export function fraudLabel(rule: AlertRule) {
  if (isCountryAlert(rule.metric)) return [rule.metric==='fraudCdrCountry'?(rule.side==='rtpA'?'A':'B'):'',
    rule.countryNumber,rule.countryIp,rule.trustedCountries?'− '+rule.trustedCountries:''].filter(Boolean).join(' ')
  if (rule.metric==='fraudDestination') return rule.countryPrefixes
  if (rule.metric==='fraudSequential') return rule.destination || ''
  if (rule.metric==='fraudQuota') return '#'+rule.currencyId
  return ''
}

export function isRtpAlert(rule: AlertRule) {
  return rule.metric === 'mos' || rule.metric === 'loss' || rule.metric === 'jitter'
}

export function alertFilters(rule: AlertRule, end: number) {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  return { from: iso(end - rule.minutes * 60000), to: iso(end), timeField: 'callend' as const, sip: rule.sip,
    ...(rule.exclude && { codeRule: rule.exclude.split(',').map(code => '!' + code.trim()).join(',') }) }
}

export function assessAlert(rule: AlertRule, end: number, measurement: Measurement | null): AlertReading {
  if (!measurement) return { end, status: 'failed', value: null, samples: 0 }
  const { value, samples } = measurement
  if (value === null || (!['calls','fraudDestination','fraudSequential','fraudCdrCountry','fraudRegisterCountry'].includes(rule.metric) && samples < rule.minimum))
    return { end, status: 'insufficient', value, samples }
  const threshold = rule.threshold
  const alarm = { gt: value > threshold, gte: value >= threshold, lt: value < threshold, lte: value <= threshold }
  return { end, status: alarm[rule.comparison] ? 'alarm' : 'normal', value, samples }
}
