import { z } from 'zod'
import { validCallDate } from './callDate.ts'

const id=z.int().min(1).max(2147483647)
const text=z.string().trim().regex(/^[^<>\p{Cc}]*$/u)
const name=text.min(1).max(45)
const description=z.string().max(4000).regex(/^[^<>\0]*$/).nullable()
const code=z.string().regex(/^[A-Z]{3}$/)
const price=z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,8})?$/)
const dial=z.string().regex(/^\+?\d{1,31}$/)
const impulse=z.int().min(1).max(86400)
const hour=z.int().min(0).max(23),minute=z.int().min(0).max(59)
const format=z.enum(['original','normalized','both'])
const flag=z.literal([0,1])
const assignment=z.strictObject({name,id_billing:id,description})
const address={ip:z.ipv4(),mask:z.int().min(0).max(32),description}
const number={number:dial,fixed:flag,description}
const side=z.enum(['src','dst','both'])
export const billingForms={
  billing:z.strictObject({
    name,currency_code:code.nullable(),default_customer_billing:flag,default_price:price,default_t1:impulse,
    default_t2:impulse,default_use_for_number_format:format,peak_offpeak:flag,default_price_peak:price.nullable(),
    default_peak_starts_hour:hour.nullable(),default_peak_starts_minute:minute.nullable(),
    default_peak_ends_hour:hour.nullable(),default_peak_ends_minute:minute.nullable(),
    default_weekend_start:z.int().min(1).max(7).nullable(),description,
  }).refine(p=>Number(p.default_price)>0 && (!p.peak_offpeak ||
    (Number(p.default_price_peak)>0 && p.default_peak_starts_hour!=null && p.default_peak_ends_hour!=null &&
    p.default_peak_starts_minute!=null && p.default_peak_ends_minute!=null &&
    (p.default_peak_starts_hour!==p.default_peak_ends_hour || p.default_peak_starts_minute!==p.default_peak_ends_minute)))),
  billing_rule:z.strictObject({id_billing:id,name,prefix_number:dial.nullable(),fixed_number:dial.nullable(),
    price:price.nullable(),price_peak:price.nullable(),toll_free:flag,t1:impulse,t2:impulse,use_for_number_format:format.nullable()})
    .refine(r=>!!r.prefix_number!==!!r.fixed_number),
  billing_customer_assignment:assignment,
  billing_customer_assignment_addresses:z.strictObject({id_customer_assignment:id,...address}),
  billing_customer_assignment_numbers:z.strictObject({id_customer_assignment:id,...number}),
  billing_operator_assignment:assignment,
  billing_operator_assignment_addresses:z.strictObject({id_operator_assignment:id,...address}),
  billing_operator_assignment_numbers:z.strictObject({id_operator_assignment:id,...number}),
  billing_exclude_addresses:z.strictObject({side,...address}),
  billing_exclude_numbers:z.strictObject({side,...number}),
  billing_exclude_domains:z.strictObject({side,domain:z.hostname().max(32),description}),
  currency:z.strictObject({code,name,custom_code:text.max(10).nullable(),main_currency:flag,description}),
}
export type BillingKind=keyof typeof billingForms
export type BillingValues={ [K in BillingKind]:z.infer<(typeof billingForms)[K]> }
export type BillingCatalog={ [K in BillingKind]:(BillingValues[K]&{id:number})[] }
export const billingNames:Record<BillingKind,string>={
  billing:'Тарифы',billing_rule:'Правила номеров',currency:'Валюты',
  billing_customer_assignment:'Клиенты',billing_customer_assignment_addresses:'IP клиентов',
  billing_customer_assignment_numbers:'Номера клиентов',billing_operator_assignment:'Операторы',
  billing_operator_assignment_addresses:'IP операторов',billing_operator_assignment_numbers:'Номера операторов',
  billing_exclude_addresses:'Исключения IP',billing_exclude_numbers:'Исключения номеров',billing_exclude_domains:'Исключения доменов',
}
export const billingKinds=Object.keys(billingForms) as BillingKind[]
export type BillingData=Record<string,string|number|null>
export type BillingEntry={id:number,kind:BillingKind,title:string,values:BillingData|null}
export type BillingRights={create:boolean,edit:boolean,remove:boolean}
const version=z.string().regex(/^[a-f0-9]{64}$/)
const kind=z.enum(billingKinds)
const key=z.strictObject({ID:z.string().regex(/^[1-9]\d{0,19}$/).refine(v=>v.length<20||v<='18446744073709551615'),
  calldate:z.string().refine(validCallDate),stamp:version})
export const billingCommand=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),kind,id:id.optional(),version,values:z.record(z.string().max(64),z.union([z.string().max(4000),z.number(),z.null()]))}),
  z.strictObject({action:z.literal('delete'),kind,id,version}),
  z.strictObject({action:z.literal('reload'),version}),
  z.strictObject({action:z.literal('apply'),version,keys:z.array(key).min(1).max(100)}),
])
export const billingQuery=z.strictObject({page:z.coerce.number().int().min(1).max(1000).default(1),
  hours:z.coerce.number().int().min(1).max(8760).default(24),calls:z.literal('1').optional()})
export type BillingCommand=z.infer<typeof billingCommand>
export type RateResult={name:string,amount:string,currency:string,currencyId:number|null,seconds:number}
export type NativeBill={ID:string,calldate:string,caller:string|null,called:string|null,connect_duration:number|null,
  customer:RateResult|null,operator:RateResult|null,storedCustomer:string,storedOperator:string,stamp:string,canApply:boolean}
export type NativeBillingPage={entries:BillingEntry[],rights:Partial<Record<BillingKind,BillingRights>>,version:string,
  supported:boolean,canApply:boolean,more:boolean,rows:NativeBill[]}
