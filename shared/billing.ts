import { z } from 'zod'
const number=z.string().trim().regex(/^(?:\+?\d{1,40})?$/)
const price=z.string().regex(/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/)
export const tariff=z.strictObject({
  name:z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u),
  side:z.enum(['customer','operator']),currency:z.string().regex(/^[A-Z]{3}$/),
  ip:z.union([z.literal(''),z.ipv4()]),prefix:number,exact:z.boolean(),normalize:z.boolean(),
  price,t1:z.int().min(0).max(86400),t2:z.int().min(1).max(86400),
  peak:z.boolean(),peakPrice:price,start:z.int().min(0).max(23),end:z.int().min(0).max(23),
}).refine(r=>(!r.exact || !!r.prefix) && (!r.peak||r.start!==r.end) &&
  (!r.normalize||!r.prefix||!!normalized(r.prefix)))
export type Tariff=z.infer<typeof tariff>
export type Billable={called:string|null,source:string|null,destination:string|null,connect_duration:number|null,calldate:string}
const normalized=(value:string)=>value.replace(/^(?:\+|00)/,'')
const prefix=(r:Tariff)=>r.normalize?normalized(r.prefix):r.prefix
export const tariffList=z.array(tariff).max(200).refine(rows=>
  new Set(rows.map(r=>JSON.stringify([r.side,r.ip,prefix(r),r.exact,r.normalize]))).size===rows.length)
function micros(value:string) {
  const [whole,fraction='']=value.split('.')
  return BigInt(whole!)*BigInt(1000000)+BigInt(fraction.padEnd(6,'0'))
}

export function priceCall(rows:Tariff[],call:Billable,side:Tariff['side']) {
  const ip=side==='customer'?call.source:call.destination
  let chosen:Tariff|undefined,rank=-1
  for (const r of rows) {
    if (r.side!==side || (r.ip && r.ip!==ip)) continue
    const dialed=r.normalize?normalized(call.called??''):call.called??''
    const match=prefix(r)
    if (r.exact?dialed!==match:!dialed.startsWith(match)) continue
    const weight=(r.ip?200:0)+(r.exact?100:0)+match.length
    if (weight>rank) {rank=weight;chosen=r}
  }
  if (!chosen) return null
  const r=chosen,hour=Number(call.calldate.slice(11,13))
  const peak=r.peak && (r.start<r.end?hour>=r.start&&hour<r.end:hour>=r.start||hour<r.end)
  const rate=peak?r.peakPrice:r.price
  const duration=Number(call.connect_duration)
  const seconds=duration>0?r.t1+Math.ceil(Math.max(0,duration-r.t1)/r.t2)*r.t2:0
  // Round once after applying both impulses. Price is stored to six decimals.
  const cost=(micros(rate)*BigInt(seconds)+BigInt(30))/BigInt(60)
  const amount=String(cost/BigInt(1000000))+'.'+String(cost%BigInt(1000000)).padStart(6,'0')
  return {name:r.name,seconds,currency:r.currency,rate,peak,amount}
}
