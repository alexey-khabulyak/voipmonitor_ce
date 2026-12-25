import { utcInstant, wallTime } from './wallTime.ts'

// GUI 2026.9.2.901 getDefaultDateFrom uses getTimeInterval()[0] only.
// Relative minute presets start at a whole minute. Calendar presets start at midnight.
const minutes={
  last_15m:15, last_30m:30, last_60m:60, last_hour:60, last_2h:120, last_3h:180,
  last_8h:480, last_24h:1440, last_week_time:7*1440, last_month_time:30*1440, last_year_time:365*1440,
}
const days={
  today:0, last_2d:2, last_3d:3, last_7d:7, last_week:7, last_8d:8, last_30d:30,
  last_month:30, last_60d:60, last_90d:90, last_year:365,
}
const calendar=['current_hour','this_hour','yesterday','this_week_m','this_week_s','this_month','prev_month'] as const
export type NativeCdrPeriod =
  | {type:'specified_days',days:number}
  | {type:keyof typeof minutes | keyof typeof days | typeof calendar[number]}

export function nativeCdrPeriod(type='specified_days',count='0'):NativeCdrPeriod|null {
  if(type==='specified_days') return /^\d{1,4}$/.test(count) ? {type,days:Number(count)} : null
  if(Object.hasOwn(minutes,type) || Object.hasOwn(days,type) || calendar.some(k=>k===type))
    return {type} as NativeCdrPeriod
  return null
}

const instant=(ms:number)=>new Date(ms).toISOString().slice(0,19)+'Z'
export function nativeCdrStart(period:NativeCdrPeriod,zone:string,now=Date.now()) {
  const {type}=period
  if(Object.hasOwn(minutes,type)) return instant((Math.floor(now/60000)-minutes[type as keyof typeof minutes])*60000)
  if(type==='current_hour') return instant(Math.floor(now/3600000)*3600000)
  const offset=type==='specified_days' ? period.days : Object.hasOwn(days,type) ? days[type as keyof typeof days] : 0
  // The original subtracts elapsed 24-hour days before taking the local date.
  const local=wallTime(now-offset*86400000,zone)
  if(type==='this_hour') return utcInstant(local.slice(0,13)+':00:00',zone)
  const date=new Date(local.slice(0,10)+'T00:00:00Z')
  switch(type) {
    case 'yesterday': date.setUTCDate(date.getUTCDate()-1); break
    case 'this_week_m': date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7); break
    case 'this_week_s': date.setUTCDate(date.getUTCDate()-date.getUTCDay()); break
    case 'this_month': date.setUTCDate(1); break
    case 'prev_month': date.setUTCMonth(date.getUTCMonth()-1,1); break
  }
  return utcInstant(date.toISOString().slice(0,19),zone)
}
