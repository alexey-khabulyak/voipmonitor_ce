import { wallTime, utcInstant } from './wallTime.ts'

export const previewMetrics = ['total_perc','duration_all','asr_all','acd_all'] as const
export const extraMetrics={
  packets_lost_all:'packet_loss_perc_mult1000',mos_all:'mos_min_mult10', jitter_all:'jitter_mult10', delay_all:'delay_avg_mult100',
  pdd_all:'progress_time', pbd_all:'post_bye_delay', response_time_100_all:'response_time_100',
} as const
export type ExtraMetric=keyof typeof extraMetrics
export type PreviewMetric = typeof previewMetrics[number] | ExtraMetric
export const metricDecimals:Record<PreviewMetric,number>={
  total_perc:1,duration_all:1,asr_all:0,acd_all:0,packets_lost_all:3,mos_all:2,jitter_all:2,delay_all:2,
  pdd_all:3,pbd_all:3,response_time_100_all:0,
}
export const metricHeadings:Record<PreviewMetric,string>={
  total_perc:'%',duration_all:'∑ мин',asr_all:'ASR',acd_all:'ACD',packets_lost_all:'PL',mos_all:'MOS',jitter_all:'J',
  delay_all:'D',pdd_all:'PDD',pbd_all:'PBD',response_time_100_all:'100 Trying, мс',
}
export function availableMetrics(extra:ExtraMetric[]=[],noRtp=false):PreviewMetric[] {
  return [...previewMetrics,...extra.filter(key=>Object.hasOwn(extraMetrics,key) &&
    (!noRtp || !['packets_lost_all','mos_all','jitter_all','delay_all'].includes(key)))]
}
export const timeGroups=['by_minutes','by_hours','by_days'] as const
export type PreviewGroup = 'sipcallerip'|'sipcalledip'|'caller'|'called'
  | typeof timeGroups[number] | 'lastSIPresponse' | 'a_ua' | 'b_ua' | 'caller_number_domain' | 'called_number_domain'
export const byTime=(group:PreviewGroup)=>timeGroups.some(key=>key===group)
export type PreviewRow = {label:string,domain?:string|null,count:number} & Partial<Record<PreviewMetric,number|null>>
export type ReportTable={headings:string[],lines:string[][]}
export type ReportPreview = {
  tables?:ReportTable[]
  images?:{name:string,png:string}[]
  links?:string[]
  group:PreviewGroup
  metrics:PreviewMetric[]
  from:string
  through:string
  zone:string
  note:string|null
  rows:PreviewRow[]
}

export function previewInterval(minutes:number,zone:string,now:number) {
  if (!Number.isInteger(minutes) || minutes<1 || minutes>1440) throw new RangeError('Invalid interval')
  const end=Math.floor(now/1000)*1000
  const start=end-minutes*60000
  const stamp=(time:number,tz:string)=>wallTime(time,tz).replace('T',' ')
  return {from:stamp(start,zone),through:stamp(end-1000,zone),zone,start:stamp(start,'UTC'),end:stamp(end,'UTC')}
}

// A scheduled daily report covers completed local calendar days. Convert the
// two midnights separately so that a DST transition doesn't shift the range.
export function previewDays(days:number,zone:string,now:number,month?:'current'|'previous'|null) {
  const local=new Date(wallTime(now,zone)+'Z')
  const today=local.toISOString().slice(0,10)
  const date=(n:number)=>new Date(Date.parse(today+'T00:00:00Z')-86400000*n).toISOString().slice(0,10)
  const midnight=(day:string)=>utcInstant(day+'T00:00:00',zone).slice(0,19).replace('T',' ')
  if (month) {
    local.setUTCDate(1)
    const current=local.toISOString().slice(0,10)
    if (month==='current') return {from:current,through:date(1),zone,start:midnight(current),end:midnight(today)}
    local.setUTCMonth(local.getUTCMonth()-1)
    const from=local.toISOString().slice(0,10)
    const through=new Date(Date.parse(current+'T00:00:00Z')-86400000).toISOString().slice(0,10)
    return {from,through,zone,start:midnight(from),end:midnight(current)}
  }
  if (!Number.isInteger(days) || days<1 || days>365) throw new RangeError('Invalid period')
  return {from:date(days),through:date(1),zone,start:midnight(date(days)),end:midnight(today)}
}
