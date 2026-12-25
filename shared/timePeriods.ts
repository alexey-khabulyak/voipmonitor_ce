import { z } from 'zod'

const range = (max:number) => {
  const part = z.int().min(1).max(max)
  return z.tuple([part,part])
}
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const zone = z.string().max(80).refine(name => {
  if (!/^(UTC|[a-zA-Z]+\/[a-zA-Z_0-9+/-]+)$/.test(name)) return false
  try { new Intl.DateTimeFormat('en',{timeZone:name}); return true } catch { return false }
})

export const timePeriod = z.strictObject({
  zone,
  clock:z.tuple([clock,clock]).optional(),
  weekday:range(7).optional(),
  monthDay:range(31).optional(),
  month:range(12).optional(),
}).refine(value => !!(value.clock || value.weekday || value.monthDay || value.month))
  .refine(value => !value.clock || value.clock[0]!==value.clock[1])

export type TimePeriod = z.infer<typeof timePeriod>
export const dayMs = 86400000
export const periodMaxDays = 366
export function withinPeriodLimit(input:{from?:string,to?:string}) {
  return !input.from || !input.to || Date.parse(input.to)-Date.parse(input.from)<=periodMaxDays*dayMs
}

export function matchesStartDay(local:Date,period:TimePeriod) {
  function includes(value:number,bounds?:[number,number]) {
    if (!bounds) return true
    const [start,end] = bounds
    return start<=end ? value>=start && value<=end : value>=start || value<=end
  }
  return includes(local.getUTCDay() || 7,period.weekday) && includes(local.getUTCDate(),period.monthDay) &&
    includes(local.getUTCMonth()+1,period.month)
}
