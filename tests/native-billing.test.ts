import test from 'node:test'
import assert from 'node:assert/strict'
import { billingForms,billingKinds,billingCommand,type BillingCatalog } from '../shared/nativeBilling.ts'
import { billingValues } from '../server/utils/native-billing.ts'
import { displayMicros,rateNativeCall } from '../server/utils/native-rating.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { cdrColumnsFor } from '../app/utils/cdrColumns.ts'
import type { Identity } from '../shared/access.ts'

const plan={id:1,name:'Base',default_price:'0.01234567',default_t1:10,default_t2:6,default_customer_billing:1,
  currency_code:'USD',default_use_for_number_format:'original',peak_offpeak:0,default_price_peak:null,
  default_peak_starts_hour:null,default_peak_ends_hour:null,default_peak_starts_minute:null,
  default_peak_ends_minute:null,default_weekend_start:null,description:null} as const
const call={caller:'1001',called:'+44123',source:'192.0.2.3',destination:'198.51.100.5',connect_duration:30,
  calldate:'2026-12-23 09:00:00.000',caller_domain:'source.example',called_domain:'dest.example'}
function catalog() {
  const c=Object.fromEntries(billingKinds.map(k=>[k,[]])) as unknown as BillingCatalog
  c.billing.push({...plan})
  c.currency.push({id:9,code:'USD',name:'Dollar',custom_code:null,main_currency:1,description:null})
  return c
}
test('stock rating uses eight decimals per minute and rounds only at the end',()=>{
  const c=catalog()
  assert.deepEqual(rateNativeCall(c,call,'customer'),{name:'Base',currency:'USD',currencyId:9,seconds:34,amount:'0.006996'})
  assert.equal(rateNativeCall(c,call,'operator'),null)
  assert.equal(rateNativeCall(c,{...call,connect_duration:null},'customer'),null)
  assert.equal(rateNativeCall(c,{...call,connect_duration:0.1},'customer')?.seconds,10)
  assert.equal(displayMicros('18446744073709551615'),'18446744073709.551615')
})
test('fixed numbers precede the longest matching prefix, inherited format and toll free',()=>{
  const c=catalog()
  const pattern={id:1,name:'prefix',id_billing:1,prefix_number:'+4',fixed_number:null,t1:10,t2:6,toll_free:0,
    price:'0.6',price_peak:null,use_for_number_format:null} as const
  c.billing_rule.push(pattern,{...pattern,id:2,prefix_number:'44',use_for_number_format:'normalized',price:'0.04567891'})
  assert.equal(rateNativeCall(c,call,'customer')?.amount,'0.340000')
  c.billing_rule[0]!.prefix_number='4'
  assert.equal(rateNativeCall(c,call,'customer')?.amount,'0.025885')
  c.billing_rule.push({...pattern,id:3,name:'Free',fixed_number:'+44123',prefix_number:null,toll_free:1})
  assert.equal(rateNativeCall(c,call,'customer')?.amount,'0.000000')
})
test('assignments use source for customer and destination for operator, exclusions win',()=>{
  const c=catalog()
  c.billing.push({...plan,id:2,name:'Operator',default_customer_billing:0})
  c.billing_operator_assignment.push({id:7,id_billing:2,name:'Outbound',description:null})
  c.billing_operator_assignment_addresses.push({id:3,id_operator_assignment:7,ip:'198.51.100.0',mask:24,description:null})
  assert.equal(rateNativeCall(c,call,'operator')?.name,'Operator')
  c.billing_customer_assignment.push({id:8,id_billing:2,name:'Customer',description:null})
  c.billing_customer_assignment_numbers.push({id:9,id_customer_assignment:8,number:'1001',fixed:1,description:null})
  assert.equal(rateNativeCall(c,call,'customer')?.name,'Operator')
  c.billing_exclude_numbers.push({id:1,side:'dst',number:'44',fixed:0,description:null})
  assert.equal(rateNativeCall(c,call,'operator'),null)
  c.billing_exclude_numbers=[]
  c.billing_exclude_domains.push({id:1,side:'src',domain:'source.example',description:null})
  assert.equal(rateNativeCall(c,call,'customer'),null)
})
test('peak pricing observes UTC boundaries and weekends',()=>{
  const c=catalog()
  Object.assign(c.billing[0]!,{peak_offpeak:1,default_peak_starts_hour:9,default_peak_starts_minute:0,
    default_peak_ends_hour:17,default_peak_ends_minute:0,default_price:'0.6',default_price_peak:'1.2'})
  assert.equal(rateNativeCall(c,call,'customer')?.amount,'0.680000')
  assert.equal(rateNativeCall(c,{...call,calldate:'2026-12-26 09:00:00'},'customer')?.amount,'0.340000')
  assert.equal(rateNativeCall(c,{...call,calldate:'2026-12-23 08:59:50'},'customer')?.amount,'0.580000')
  assert.equal(rateNativeCall(c,{...call,calldate:'2026-12-23 08:59:35'},'customer')?.amount,'0.340000')
  Object.assign(c.billing[0]!,{default_price_peak:'0.00000000'})
  assert.equal(rateNativeCall(c,{...call,calldate:'2026-12-26 09:00:00'},'customer'),null)
  Object.assign(c.billing[0]!,{default_price:'0',default_price_peak:'1.2'})
  assert.equal(rateNativeCall(c,call,'customer'),null)
})
test('unsupported billing profiles stay read only, price columns require a native capability',()=>{
  assert.equal(billingValues('billing',{...plan,id_holiday_state:1}),null)
  assert.equal(billingValues('billing',{...plan,timezone_name:'Europe/Paris'}),null)
  assert.equal(billingValues('billing_customer_assignment',{id:1,id_billing:1,name:'A',description:null,limitation_for_sensors:1}),null)
  assert.equal(billingForms.billing.safeParse({...billingValues('billing',plan),default_price:'1.123456789'}).success,false)
  assert.equal(billingCommand.safeParse({action:'apply',keys:[],version:'a'.repeat(64)}).success,false)
  const actor:Identity={id:'gui:1',provider:'voipmonitor',name:'test',pending:false,grants:['billing','calls','users','groups']}
  assert.deepEqual(apiRights('/api/native-billing','POST',{},false,false,actor),actor.grants)
  assert.equal(apiRights('/api/billing','POST',{},false,false,actor),null)
  assert.equal(apiRights('/api/native-billing','POST',{},true,false,actor),null)
  assert.equal(cdrColumnsFor(actor).some(c=>c.key==='price'),false)
  actor.nativeActions={auditMode:0,journals:'none',fax:false,uploadPcap:false,messageFile:false,billingPrices:true}
  assert.equal(cdrColumnsFor(actor).some(c=>c.key==='price'),true)
})
