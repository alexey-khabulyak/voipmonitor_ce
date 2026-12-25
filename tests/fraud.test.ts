import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { measureAlert } from '../server/utils/alert-query.ts'
import {countryChanges} from '../server/utils/country-changes.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { alertFilters, alertRule, assessAlert, windowsForMetric } from '../shared/alerts.ts'
import { fraudReading } from '../server/utils/fraud.ts'
const base={name:'fraud',enabled:true,recipients:[],mailLanguage:'en',side:'rtpA',comparison:'gt',threshold:1,minutes:5,minimum:1,sip:'all',exclude:''}
const data=[
  {caller:'A',called:'+4412345',price:1000000,currency:2},
  {caller:'A',called:'004912345',price:200001,currency:2},
  {caller:'B',called:'+4412345',price:9000000,currency:3},
  {caller:'A',called:'4412345',price:null,currency:null},
]
test('anti-fraud country selection uses full international prefixes without local false positives',()=>{
  const rule=alertRule.parse({...base,metric:'fraudDestination',countryPrefixes:'44, 49'})
  assert.equal(fraudReading(rule,data).value,3)
  assert.equal(fraudReading(rule,data.slice(3)).value,0)
  assert.equal(assessAlert(rule,0,fraudReading(rule,[])).status,'normal')
  assert.ok(!alertRule.safeParse({...base,metric:'fraudDestination'}).success)
})
test('sequential threshold is per destination and fires only above the limit',()=>{
  const rule=alertRule.parse({...base,metric:'fraudSequential'})
  assert.equal(assessAlert(rule,0,fraudReading(rule,data.slice(0,2))).status,'normal')
  assert.equal(assessAlert(rule,0,fraudReading(rule,data)).status,'alarm')
  assert.equal(fraudReading({...rule,destination:'4412345'},data).value,1)
})
test('ten-minute sequential alert applies the limit to each destination with an exclusive end',()=>{
  const rule=alertRule.parse({...base,metric:'fraudSequential',minutes:10,threshold:100})
  const end=Date.parse('2026-12-20T00:05:00Z')
  assert.deepEqual(alertFilters(rule,end),{timeField:'callend',from:'2026-12-19T23:55:00Z',to:'2026-12-20T00:05:00Z',sip:'all'})
  const rows=[...Array(100).fill(data[0]),...Array(100).fill(data[1])]
  assert.equal(assessAlert(rule,end,fraudReading(rule,rows)).status,'normal')
  rows.push(data[0])
  assert.equal(assessAlert(rule,end,fraudReading(rule,rows)).status,'alarm')
  assert.equal(fraudReading({...rule,destination:data[1]!.called},rows).value,100)
  assert.deepEqual(windowsForMetric(rule.metric),[1,5,10,15,30,60])
  assert.deepEqual(windowsForMetric('calls'),[1,5,15,30,60])
  assert.equal(alertRule.safeParse({...rule,metric:'calls'}).success,false)
  assert.equal(alertRule.safeParse({...rule,minutes:11}).success,false)
})

test('customer quota isolates currencies and callers and excludes unpriced CDRs',()=>{
  const rule=alertRule.parse({...base,metric:'fraudQuota',currencyId:2})
  assert.deepEqual(fraudReading(rule,data),{samples:2,value:1.200001})
  assert.equal(fraudReading(rule,[...data,{...data[0]!,caller:'B'}]).value,1.200001)
  assert.equal(assessAlert(rule,0,fraudReading({...rule,currencyId:8},data)).status,'insufficient')
})

test('labelled traffic windows distinguish known risks, benign repeats and international lookalikes',()=>{
  const rules=[{metric:'fraudDestination',countryPrefixes:'44'},{metric:'fraudSequential'},{metric:'fraudQuota',currencyId:2}]
    .map(r=>alertRule.parse({...base,...r,threshold:r.metric==='fraudDestination'?0:r.metric==='fraudQuota'?5:3}))
  const call=(called:string,price=1000000,caller='1001',currency=2)=>({called,price,caller,currency})
  const normal=[
    [call('44100')], [call('+49111')], [call('0041123')], [call('+1400',6000000,'1001',4)],
    [call('100'),call('100'),call('100')], [call('100',5000000)],
    [call('101',4000000),call('101',4000000,'1002')],
    [call('101'),call('102'),call('103'),call('104')],
  ]
  const risks=[[call('0044100')],[call('+44200')],Array(4).fill(call('100')),[call('101',2500000),call('102',2500001)]]
  const flagged=(rows:ReturnType<typeof call>[])=>rules.some(rule=>assessAlert(rule,0,fraudReading(rule,rows)).status==='alarm')
  assert.equal(normal.filter(flagged).length,0)
  assert.equal(risks.filter(flagged).length,4)
})

test('SQL anti-fraud matches the reference for explicit prefixes, exact keys, currency and large windows',async t=>{
  const sqlite=new DatabaseSync(':memory:')
  sqlite.function('regexp',(pattern,value)=>Number(value!=null && new RegExp(String(pattern)).test(String(value))))
  const db=new Kysely<Schema>({dialect:new SqliteDialect({database:{
    close:()=>sqlite.close(),
    prepare(query:string) {
      assert.doesNotMatch(query,/limit|50001/i)
      const st=sqlite.prepare(query.replaceAll(' as binary',' as blob'))
      return {reader:true,all:(params:string[])=>st.all(...params)}
    }
  } as unknown as DatabaseSync})})
  t.after(()=>db.destroy())
  const end=Date.parse('2026-12-20T00:05:00Z')
  const rows=[...data,...['+1','0012','+44123\n','+44','00044','0044','+４４','1','1 ','X','x','',null]
    .map((called,i)=>({caller:['A ','a',null,''][i%4]!,called,price:200001,currency:2}))]
  const rules=[{metric:'fraudDestination',countryPrefixes:'1, 44, 49, 441'},{metric:'fraudSequential'},
    {metric:'fraudSequential',destination:'1'},{metric:'fraudQuota',currencyId:2},{metric:'fraudQuota',currencyId:8}]
    .map(r=>alertRule.parse({...base,...r,exclude:'407'}))
  sqlite.exec(`CREATE TABLE cdr(calldate,callend,lastSIPresponseNum,caller TEXT COLLATE NOCASE,
    called TEXT COLLATE NOCASE,price_customer_mult1000000,price_customer_currency_id)`)
  for(const rule of rules) assert.deepEqual(await measureAlert(db,rule,end),fraudReading(rule,[]))
  const insert=sqlite.prepare("insert into cdr values ('2026-12-19 23:59:00','2026-12-20 00:00:00',200,?,?,?,?)")
  for(const row of rows) insert.run(row.caller,row.called,row.price,row.currency)
  sqlite.exec(`insert into cdr values('2026-12-20 00:00:00','2026-12-20 00:05:00',200,'A','+441',10000000,2),
    ('2026-12-20 00:00:00','2026-12-20 00:01:00',407,'A','+441',10000000,2)`)
  for(const rule of rules) assert.deepEqual(await measureAlert(db,rule,end),fraudReading(rule,rows))
  sqlite.exec(`delete from cdr; with recursive n(i) as (select 1 union all select i+1 from n where i<50001)
    insert into cdr select '2026-12-20 00:00:00','2026-12-20 00:01:00',200,'A','+441',1000000,2 from n`)
  for(const i of [0,1,3]) assert.deepEqual(await measureAlert(db,rules[i]!,end),{samples:50001,value:50001})
})

test('CDR and REGISTER country changes respect scope, previous window, unknown IP and trusted destinations',()=>{
  const baseEvent={time:'11:59',subscriber:'123',domain:'test',sensor:1,ip:1}
  const events=[baseEvent,{...baseEvent,time:'12:00',ip:0},{...baseEvent,time:'12:01',ip:2},
    {...baseEvent,time:'12:02',sensor:2,ip:1},{...baseEvent,time:'12:03',domain:'other',ip:1},
    {...baseEvent,time:'12:04',ip:1},{...baseEvent,time:'12:05',sensor:null,ip:2}]
  const lookup=(ip:string)=>ip==='0.0.0.1'?'DE':ip==='0.0.0.2'?'FR':undefined
  for(const metric of ['fraudCdrCountry','fraudRegisterCountry']){
    const rule=alertRule.parse({...base,metric,trustedCountries:'de'})
    assert.deepEqual(countryChanges(rule,events,'12:00',lookup),{samples:2,value:1})
    assert.deepEqual(countryChanges({...rule,countryNumber:'456'},events,'12:00',lookup),{samples:0,value:0})
    assert.equal(countryChanges({...rule,countryIp:'0.0.0.1'},events,'12:00',lookup).value,0)
    assert.equal(countryChanges({...rule,trustedCountries:undefined},events,'12:00',lookup).value,2)
  }
  assert.equal(alertRule.safeParse({...base,metric:'fraudRegisterCountry',exclude:'401'}).success,false)
  assert.equal(alertRule.safeParse({...base,metric:'calls',trustedCountries:'DE'}).success,false)
})

test('a country alarm ends in a quiet window and is raised again by the next change',()=>{
  const rule=alertRule.parse({...base,metric:'fraudCdrCountry',comparison:'gt',threshold:0})
  assert.equal(assessAlert(rule,0,{samples:1,value:1}).status,'alarm')
  assert.equal(assessAlert(rule,0,countryChanges(rule,[],'12:00',()=>undefined)).status,'normal')
})
