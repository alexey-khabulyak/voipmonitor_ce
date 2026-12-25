import { sensorRange } from './sensor-clock.ts'
import { deletePrivilege } from './native-privileges.ts'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { sql,type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import { billingForms,billingKinds,type BillingCatalog,type BillingCommand,type BillingData,type BillingEntry,
  type BillingKind,type NativeBill,type NativeBillingPage } from '../../shared/nativeBilling.ts'
import { ipNumber,dotted } from '../../shared/ipRanges.ts'
import { displayMicros,rateNativeCall,type PricedCall } from './native-rating.ts'

type Db=Kysely<Schema>
type Raw=BillingData & {id:number}
type Meta={tbl:string,col:string,actions:string,engine:string,removable:number}
const extra=['billing_customer_assignment_sensors','billing_operator_assignment_sensors',
  'billing_customer_assignment_digest_usernames','international_rules','billing_agregation_settings']
const priceCols=['price_customer_mult1000000','price_operator_mult1000000','price_customer_currency_id','price_operator_currency_id']
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function fail(statusCode=409):never {throw createError({statusCode,statusMessage:'Billing operation unavailable'})}

export function billingValues(kind:BillingKind,row:Raw):BillingData|null {
  const values:BillingData={}
  for(const field of Object.keys(billingForms[kind].shape)) {
    if(!(field in row)) return null
    const value=row[field]??null
    if(field==='ip' && typeof value==='number') values.ip=dotted(value)
    else if(['toll_free','peak_offpeak','default_customer_billing','fixed','main_currency'].includes(field)) values[field]=value??0
    else if(field==='default_use_for_number_format') values[field]=value??'both'
    else if(field==='currency_code' && !value) values[field]=null
    else values[field]=value
  }
  if(kind==='billing' && (row.id_holiday_state || (row.peak_offpeak && !row.timezone_name) || !['','UTC','Etc/UTC'].includes(String(row.timezone_name??'')) ||
    (row.default_use_for_number_type??'both')!=='both')) return null
  if(kind==='billing_rule' && (row.regex_number || row.override_default_peak_offpeak || (row.use_for_number_type??'both')!=='both')) return null
  if(kind.endsWith('_assignment') && Object.keys(row).some(k=>!['name','id','description','id_billing'].includes(k)&&!!row[k])) return null
  const parsed=billingForms[kind].safeParse(values)
  return parsed.success?parsed.data:null
}

async function snapshot(db:Db,actor:ServerIdentity,lock=false) {
  const meta=(await sql<Meta>`select c.table_name tbl,c.column_name col,c.privileges actions,t.engine as engine,
    ${deletePrivilege()} removable
    from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
    where c.table_schema=database() and (c.table_name in (${sql.join([...billingKinds,...extra])})
      or (c.table_name='cdr' and c.column_name in (${sql.join(priceCols)})))`.execute(db)).rows
  const entries:BillingEntry[]=[],rights:NativeBillingPage['rights']={}
  const catalog={} as BillingCatalog
  const revisions:unknown[]=[]
  let supported=true,aggregation=false
  for(const kind of billingKinds) {
    const cols=meta.filter(m=>m.tbl===kind)
    const has=(k:string,op:string)=>cols.some(c=>c.col===k && c.actions.split(',').includes(op))
    const fields=Object.keys(billingForms[kind].shape)
    const out:(BillingData&{id:number})[]=[]
    Object.assign(catalog,{[kind]:out})
    if(!['id',...fields].every(k=>has(k,'select')) || !cols.every(c=>has(c.col,'select'))) {
      supported=false
      continue
    }
    const writable=cols[0]?.engine==='InnoDB'
    const can=(op:string)=>writable && fields.every(k=>has(k,op))
    rights[kind]={create:can('insert') && (kind!=='billing'||has('timezone_name','insert')),
      edit:can('update'),remove:writable && kind!=='currency' && Number(cols[0]?.removable)===1}
    const rows=(await sql<Raw>`select * from ${sql.table(kind)} order by id limit 5001 ${lock?sql`lock in share mode`:sql``}`.execute(db)).rows
    if(rows.length>5000) fail(413)
    revisions.push([kind,rows])
    for(const row of rows) {
      const values=billingValues(kind,row)
      if(!values) supported=false
      else out.push({...values,id:row.id})
      const title=String(row.name||row.number||row.domain||(values?.ip?values.ip+'/'+values.mask:'#'+row.id))
      entries.push({kind,id:row.id,title,values})
    }
  }
  for(const table of extra) {
    if(!meta.some(m=>m.tbl===table && m.actions.includes('select') && m.engine==='InnoDB')) {supported=false;continue}
    const rows=(await sql<BillingData>`select * from ${sql.table(table)} limit 2 ${lock?sql`lock in share mode`:sql``}`.execute(db)).rows
    revisions.push([table,rows])
    if(table==='billing_agregation_settings') aggregation=rows.length>1 || rows.some(r=>!!(r.enable_by_ip||r.enable_by_number||r.enable_by_domain))
    else if(rows.length) supported=false
  }
  const codes=catalog.currency.map(v=>v.code)
  if(new Set(codes).size!==codes.length || catalog.billing.some(p=>p.currency_code && !codes.includes(p.currency_code)) ||
    catalog.billing.filter(p=>p.default_customer_billing).length>1 || catalog.currency.some(v=>v.id>255)) supported=false
  const canApply=supported && !aggregation && !!actor.nativeActions?.billingApply &&
    priceCols.every(k=>meta.some(c=>c.tbl==='cdr' && c.col===k && c.engine==='InnoDB' && c.actions.split(',').includes('update')))
  return {catalog,entries,rights,version:hash(revisions),supported,canApply}
}

type Snapshot=Awaited<ReturnType<typeof snapshot>>
type Call=PricedCall & {ID:string,customerAmount:string|null,operatorAmount:string|null,customerId:number|null,operatorId:number|null}
type Apply=Extract<BillingCommand,{action:'apply'}>
async function prices(db:Db,state:Snapshot,hours:number,page:number,command?:Apply) {
  const [start,end]=sensorRange(hours)
  const where=command ? sql.join(command.keys.map(k=>sql`(ID=cast(${k.ID} as unsigned) and calldate=${k.calldate})`),sql` or `) :
    sql`calldate between ${start} and ${end}`
  const calls=(await sql<Call>`select ID,calldate,caller,called,connect_duration,inet_ntoa(sipcallerip) source,
    inet_ntoa(sipcalledip) destination,caller_domain,called_domain,price_customer_mult1000000 customerAmount,
    price_operator_mult1000000 operatorAmount,price_customer_currency_id customerId,price_operator_currency_id operatorId
    from cdr where ${where} order by calldate desc,ID desc
    ${command?sql`for update`:sql`limit 101 offset ${(page-1)*100}`}`.execute(db)).rows
  const saved=(amount:string|null,id:number|null)=>amount===null?'—':displayMicros(amount)+' '+(state.catalog.currency.find(c=>c.id===id)?.code??(id?'#'+id:''))
  const rows:NativeBill[]=calls.slice(0,100).map(call=>{
    const customer=state.supported?rateNativeCall(state.catalog,call,'customer'):null
    const operator=state.supported?rateNativeCall(state.catalog,call,'operator'):null
    const {ID,calldate,caller,called,connect_duration}=call
    return {ID,calldate,caller,called,connect_duration,customer,operator,stamp:hash([state.version,call]),
      storedCustomer:saved(call.customerAmount,call.customerId),storedOperator:saved(call.operatorAmount,call.operatorId),
      canApply:state.canApply && !!(customer||operator)}
  })
  return {rows,more:calls.length>100}
}

export async function nativeBillingPage(db:Db,actor:ServerIdentity,q:{hours:number,page:number,calls?:string}):Promise<NativeBillingPage> {
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const state=await snapshot(trx,actor)
    const {catalog,...view}=state
    if(q.calls && !actor.nativeActions?.billingPrices) fail(403)
    return {...view,...(q.calls ? await prices(trx,state,q.hours,q.page) : {rows:[],more:false})}
  })
}

async function apply(db:Db,state:Snapshot,command:Apply) {
  if(!state.canApply) fail(403)
  const {rows}=await prices(db,state,0,1,command)
  if(rows.length!==command.keys.length || rows.some(r=>!r.canApply ||
     !command.keys.some(k=>k.ID===r.ID && k.calldate===r.calldate && k.stamp===r.stamp))) fail()
  for(const row of rows) {
    const values=[]
    for(const side of ['customer','operator'] as const) {
      const result=row[side]
      if(!result) continue
      values.push(sql`${sql.ref('price_'+side+'_mult1000000')}=${result.amount.replace('.','')}`,
        sql`${sql.ref('price_'+side+'_currency_id')}=${result.currencyId}`)
    }
    await sql`update cdr set ${sql.join(values)} where ID=cast(${row.ID} as unsigned) and calldate=${row.calldate}`.execute(db)
  }
}

const references={id_billing:'billing',id_customer_assignment:'billing_customer_assignment',id_operator_assignment:'billing_operator_assignment'} as const
export async function changeBilling(db:Db,actor:ServerIdentity,command:BillingCommand) {
  await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const state=await snapshot(trx,actor,true)
    if(state.version!==command.version) fail()
    if(command.action==='reload') return
    if(command.action==='apply') return apply(trx,state,command)
    const {kind,id}=command
    const can=state.rights[kind]
    const existing=state.entries.find(r=>r.kind===kind && r.id===id)
    if(id && !existing?.values) fail()
    if(command.action==='delete') {
      if(!can?.remove) fail(403)
      // No cascaded deletion of rules, addresses, users or sensor bindings.
      const refs=(await sql<{child:string,col:string}>`select table_name child,column_name col
        from information_schema.key_column_usage where table_schema=database() and referenced_table_schema=database()
        and referenced_table_name=${kind} and referenced_column_name='id'`.execute(trx)).rows
      for(const ref of refs) {
        if(![...billingKinds,...extra].includes(ref.child) || !Object.hasOwn(references,ref.col)) fail()
        if((await sql`select id from ${sql.table(ref.child)} where ${sql.ref(ref.col)}=${id} limit 1 lock in share mode`.execute(trx)).rows.length) fail()
      }
      await sql`delete from ${sql.table(kind)} where id=${id}`.execute(trx)
      return
    }
    if(!can || !(id?can.edit:can.create)) fail(403)
    const parsed=billingForms[kind].safeParse(command.values)
    if(!parsed.success) fail(400)
    const data:BillingData={...parsed.data}
    for(const [field,parent] of Object.entries(references))
      if(data[field] && !state.entries.some(r=>r.kind===parent && r.id===data[field])) fail()
    if(kind==='currency' && ((existing && data.code!==existing.values?.code) ||
      state.catalog.currency.some(r=>r.id!==id && (r.code===data.code || r.main_currency && data.main_currency)))) fail()
    if(kind==='billing') {
      if(data.currency_code && !state.catalog.currency.some(c=>c.code===data.currency_code)) fail()
      if(data.default_customer_billing && state.catalog.billing.some(r=>r.id!==id && r.default_customer_billing)) fail()
      if(!id) data.timezone_name='UTC'
      else if(data.peak_offpeak && !existing?.values?.peak_offpeak) data.timezone_name='UTC'
    }
    if(typeof data.ip==='string') data.ip=ipNumber(data.ip)
    const values=sql.join(Object.entries(data).map(([field,value])=>sql`${sql.ref(field)}=${value}`))
    if(id) await sql`update ${sql.table(kind)} set ${values} where id=${id}`.execute(trx)
    else await sql`insert into ${sql.table(kind)} set ${values}`.execute(trx)
  })
}
