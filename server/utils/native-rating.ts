import { sensorMs } from './sensor-clock.ts'
import { ipNumber } from '../../shared/ipRanges.ts'
import type { BillingCatalog,BillingValues,RateResult } from '../../shared/nativeBilling.ts'

export type PricedCall={calldate:string,caller:string|null,called:string|null,connect_duration:number|null,
  source:string|null,destination:string|null,caller_domain:string|null,called_domain:string|null}
type Plan=BillingValues['billing']
const normalized=(number:string|null)=>(number||'').replace(/^(?:00|\+)/,'')
function address(ip:string|null,range:{ip:string,mask:number}) {
  if(!ip) return false
  const size=2**(32-range.mask)
  return Math.floor(ipNumber(ip)/size)===Math.floor(ipNumber(range.ip)/size)
}
function matches(number:string,pattern:{number:string,fixed:number}) {
  return pattern.fixed ? number===pattern.number : number.startsWith(pattern.number)
}

function excluded(c:BillingCatalog,call:PricedCall) {
  return (['src','dst'] as const).some(side=>{
    const ip=side==='src'?call.source:call.destination
    const domain=side==='src'?call.caller_domain:call.called_domain
    const number=normalized(side==='src'?call.caller:call.called)
    const applies=(r:{side:string})=>r.side==='both'||r.side===side
    return c.billing_exclude_addresses.some(r=>applies(r)&&address(ip,r)) ||
      c.billing_exclude_numbers.some(r=>applies(r)&&matches(number,r)) ||
      c.billing_exclude_domains.some(r=>applies(r)&&domain?.toLowerCase()===r.domain.toLowerCase())
  })
}

function assigned(c:BillingCatalog,call:PricedCall,side:'customer'|'operator') {
  const customer=side==='customer'
  const ip=customer?call.source:call.destination
  const number=normalized(customer?call.caller:call.called)
  let score=0,chosen:number|undefined
  // The daemon visits assignments in ID order. A match on both criteria
  // wins over IP alone, then number alone. Equal weights keep the first ID.
  for(const a of c[`billing_${side}_assignment`]) {
    const byIp=c[`billing_${side}_assignment_addresses`].some(r=>
      ('id_customer_assignment' in r?r.id_customer_assignment:r.id_operator_assignment)===a.id && address(ip,r))
    const byNumber=c[`billing_${side}_assignment_numbers`].some(r=>
      ('id_customer_assignment' in r?r.id_customer_assignment:r.id_operator_assignment)===a.id && matches(number,r))
    const weight=(byIp?30:0)+(byNumber?20:0)
    if(weight>score) {chosen=a.id_billing;score=weight}
  }
  return chosen??(customer?c.billing.find(p=>p.default_customer_billing)?.id:undefined)
}

function units(price:string) {
  const [whole,fraction='']=price.split('.')
  return BigInt(whole!)*BigInt(100000000)+BigInt(fraction.padEnd(8,'0'))
}
export function displayMicros(value:string|bigint) {
  const text=String(value).padStart(7,'0')
  return text.slice(0,-6)+'.'+text.slice(-6)
}
function interval(plan:Plan,at:number) {
  const date=new Date(at*1000),weekday=date.getUTCDay()+1
  const weekend=plan.default_weekend_start||7
  const start=(plan.default_peak_starts_hour||0)*60+(plan.default_peak_starts_minute||0)
  const end=(plan.default_peak_ends_hour||0)*60+(plan.default_peak_ends_minute||0)
  const minute=date.getUTCHours()*60+date.getUTCMinutes()
  const day=!!plan.peak_offpeak && !!(plan.default_peak_starts_hour || plan.default_peak_ends_hour) && start!==end && weekday!==weekend && weekday!==weekend%7+1
  const peak=day&&(start<end ? minute>=start&&minute<end : minute>=start||minute<end)
  const next=day ? Math.min(...[start,end,1440].filter(v=>v>minute)) : 1440
  // cPeakDefinition::peakCheck copies tm_sec on intraday boundaries.
  return {peak,remaining:(next-minute)*60-(next===1440?date.getUTCSeconds():0)}
}

export function rateNativeCall(c:BillingCatalog,call:PricedCall,side:'customer'|'operator'):RateResult|null {
  if(!call.connect_duration || call.connect_duration<=0 || excluded(c,call)) return null
  const id=assigned(c,call,side)
  const plan=c.billing.find(p=>p.id===id)
  if(!plan) return null
  const currency=c.currency.find(v=>v.code===plan.currency_code)
  const number=call.called||''
  const rules=c.billing_rule.filter(r=>{
    if(r.id_billing!==id) return false
    const format=r.use_for_number_format??plan.default_use_for_number_format
    const test=(n:string)=>r.fixed_number ? n===r.fixed_number : !!r.prefix_number && n.startsWith(r.prefix_number)
    return (format!=='normalized' && test(number)) || (format!=='original' && test(normalized(number)))
  })
  const weight=(r:typeof rules[number])=>r.fixed_number?100:r.prefix_number?.length||0
  const rule=rules.sort((a,b)=>weight(b)-weight(a))[0]
  const t1=rule?.t1||plan.default_t1,t2=rule?.t2||plan.default_t2
  // The sensor's revaluation entry point takes whole seconds, with a
  // one-second minimum for answered calls shorter than a second.
  const length=Math.max(1,Math.trunc(call.connect_duration))
  const start=Math.floor(sensorMs(call.calldate)/1000)
  if(!Number.isSafeInteger(length)||!Number.isFinite(start)||length>31536000) return null
  const normal=Number(rule?.price)?rule!.price:plan.default_price
  const peakPrice=Number(rule?.price_peak)?rule!.price_peak:plan.default_price_peak
  // The sensor marks the price unset if either required rate is zero,
  // even when the call never enters the missing rate's interval.
  if(!rule?.toll_free && (!t1 || !t2 || !Number(normal) || (plan.peak_offpeak && !Number(peakPrice)))) return null
  let seconds=0,cost=BigInt(0)
  while(!rule?.toll_free && seconds<length) {
    const {peak,remaining}=interval(plan,start+seconds)
    const price=peak?peakPrice:normal
    if(!price) return null
    const left=length-seconds
    const billed=seconds===0 ? t1!==t2?t1:Math.ceil(left/t1)*t1 :
      Math.ceil(Math.min(left,plan.peak_offpeak?remaining:left)/t2)*t2
    seconds+=billed
    cost+=units(price)*BigInt(billed)
  }
  // 8 fractional digits per minute → 6 per call. Round only once.
  return {name:rule?.name||plan.name,seconds,currency:currency?.code||'',currencyId:currency?.id??null,
    amount:displayMicros((cost+BigInt(3000))/BigInt(6000))}
}
