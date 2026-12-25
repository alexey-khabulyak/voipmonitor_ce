import { z } from 'zod'
import { wallTime } from './wallTime.ts'
import type { ScheduleValues } from './nativeReportSchedule.ts'

export const runRequest=z.strictObject({
  id:z.int().min(1).max(2147483647),
  action:z.enum(['send','enable','disable']),
  revision:z.string().regex(/^[a-f0-9]{64}$/),
})
export type RunRequest=z.infer<typeof runRequest>
export type RunInfo={revision:string,recipients:string[],enabled:boolean,ready:boolean}
export type RunResult={status:'accepted'|'empty'|'enabled'|'disabled'|'unavailable'|'partial'|'failed'|'unknown'|'unarchived'}
type Clock=Pick<ScheduleValues,'at_or_every'|'at_day_of_week'|'at_day_of_month'|'at_hour'|'at_min'|
  'at_hour_of_day_from'|'at_hour_of_day_to'|'every_min'|'timezone'> & {last_run_at:string|null}

// Poll at minute precision. The saved last_run_at is a UTC MySQL DATETIME.
// Avoid replaying an old slot on startup or the repeated local hour after DST.
export function reportDue(row:Clock, now:number) {
  const minute=Math.floor(now/60000)
  const zone=row.timezone || 'UTC'
  const stamp=wallTime(minute*60000,zone)
  const date=new Date(stamp+'Z')
  const hour=date.getUTCHours()
  if (row.at_day_of_month && row.at_day_of_month!==date.getUTCDate()) return false
  if (row.at_day_of_week && !row.at_day_of_week.split(',').includes(String(date.getUTCDay()+1))) return false
  const last=row.last_run_at ? Date.parse(row.last_run_at.replace(' ','T')+'Z') : null
  if (last!==null && (!Number.isFinite(last) || Math.floor(last/60000)>=minute)) return false
  if (row.at_or_every==='every') {
    const n=row.every_min
    if (!n || !Number.isInteger(n) || n<1 || n>1440) return false
    const first=row.at_hour_of_day_from ?? 0,lastHour=row.at_hour_of_day_to ?? 23
    if (first>23 || first<0 || lastHour>23 || lastHour<0) return false
    if (first<=lastHour ? hour<first || hour>lastHour : hour<first && hour>lastHour) return false
    return last===null || minute-Math.floor(last/60000)>=n
  }
  return (!row.at_or_every || row.at_or_every==='at') && row.at_hour===hour && row.at_min===date.getUTCMinutes() &&
    (last===null || wallTime(last,zone).slice(0,10)!==stamp.slice(0,10))
}

// Catch the latest real scheduled minute since the last successful poll.
// Do not replay an unknown history after startup or a calendar change.
export function reportSlotSince(row:Clock,now:number,previous?:number) {
  if(reportDue(row,now)) return now
  if(previous===undefined || !Number.isFinite(previous) || row.at_or_every==='every') return
  const floor=Math.max(previous,now-86400000)
  for(let at=Math.floor(now/60000)*60000-60000;at>floor;at-=60000) {
    if(reportDue(row,at)) return at
  }
}
