import { dayMs, matchesStartDay, periodMaxDays, type TimePeriod } from '../../shared/timePeriods.ts'
import { wallTime } from '../../shared/wallTime.ts'

type Window = [number,number]
const clockMs = (s:string) => (Number(s.slice(0,2))*60+Number(s.slice(3)))*60000

// Each constant-offset segment maps UTC to a continuous span of local wall time.
// Splitting at offset changes includes both copies of a repeated hour and skips gaps.
export function periodWindows(period:TimePeriod,from:number,to:number) {
  if (to-from>periodMaxDays*dayMs) throw new RangeError('Time period range too large')
  const start = period.clock ? clockMs(period.clock[0]) : 0
  let end = period.clock ? clockMs(period.clock[1]) : dayMs
  if (end<start) end+=dayMs
  const windows:Window[]=[]
  function appendSegment(left:number,right:number,offset:number) {
    // A night shift belongs to the date on which it began.
    const first = Math.floor((left+offset)/dayMs)*dayMs - (end>dayMs ? dayMs : 0)
    for (let date=first;date+start<right+offset;date+=dayMs) {
      if (!matchesStartDay(new Date(date),period)) continue
      const a=Math.max(left,date+start-offset)
      const b=Math.min(right,date+end-offset)
      if (a>=b) continue
      const previous=windows.at(-1)
      if (previous && previous[1]===a) previous[1]=b
      else windows.push([a,b])
    }
  }
  function offsetAt(ms:number) {
    if (period.zone==='UTC') return 0
    return Date.parse(wallTime(ms,period.zone)+'Z')-ms
  }
  // SQL dates have second precision. Probe once per UTC day and bisect a transition.
  let left=Math.floor(from/1000)*1000
  const stop=Math.floor(to/1000)*1000
  let offset=offsetAt(left)
  for(let probe=left;probe<stop;) {
    const next=Math.min(stop,probe+dayMs)
    const after=offsetAt(next)
    if (after!==offset) {
      let lo=probe,hi=next
      while (hi-lo>1000) {
        const mid=Math.floor((lo+hi)/2000)*1000
        if (offsetAt(mid)===offset) lo=mid
        else hi=mid
      }
      appendSegment(left,hi,offset)
      left=hi
      offset=after
    }
    probe=next
  }
  appendSegment(left,stop,offset)
  return windows
}
