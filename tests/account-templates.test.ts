import test from 'node:test'
import assert from 'node:assert/strict'
import { apiRights } from '../server/utils/permission-policy.ts'
import { legacyTemplates, mergeTemplates, templateListSchema } from '../shared/accountTemplates.ts'

const values={hours:24 as const,number:'',sip:'all',talkMax:'10'}
const cdr={name:'Phone',values}
const chart={name:'Quality',view:{metric:'Mos',step:0,rtpA:true,rtpB:false},
  filters:{period:{hours:24},number:'',sip:'all'}}

test('saving filters keeps input units and rejects hidden, invalid and duplicate entries',()=>{
  const schema=templateListSchema('cdr',false)
  assert.deepEqual(schema.parse([cdr]),[cdr])
  const masked=templateListSchema('cdr',true)
  assert.deepEqual(masked.parse([cdr]),[cdr])
  for(const extra of [{number:'1001'},{callerDomain:'example.test'},{headerRule:'X-Test:a'}])
    assert.equal(masked.safeParse([{...cdr,values:{...values,...extra}}]).success,false)
  for(const extra of [{dtmfSequence:'123'},{talkMax:'-1'},{extra:'forbidden'}])
    assert.equal(schema.safeParse([{...cdr,values:{...values,...extra}}]).success,false)
  assert.equal(schema.safeParse([cdr,{...cdr,name:' PHONE '}]).success,false)
  assert.equal(schema.safeParse([chart]).success,false)
  assert.equal(templateListSchema('charts',true).safeParse([chart]).success,true)
  const personal={...chart,filters:{...chart.filters,number:'1001'}}
  assert.equal(templateListSchema('charts',false).safeParse([personal]).success,true)
  assert.equal(templateListSchema('charts',true).safeParse([personal]).success,false)
})

test('old browser entries merge once, distinct filters survive duplicate names',()=>{
  const other={name:'phone',values:{...values,number:'204'}}
  const merged=mergeTemplates([cdr],[other])
  assert.deepEqual(merged.map(item=>item.name),['Phone','phone (2)'])
  assert.deepEqual(mergeTemplates(merged,[other,cdr]),merged)
  const long='а'.repeat(64)
  const copy=mergeTemplates([{...cdr,name:long}],[{...other,name:long}])
  assert.equal(copy[1]?.name.length,64)
  assert.equal(templateListSchema('cdr',false).safeParse(copy).success,true)
})

test('each template collection uses the existing module permission even when masked',()=>{
  for(const section of ['calls','charts']){
    const path='/api/'+section+'/templates'
    for(const method of ['GET','PUT']) assert.deepEqual(apiRights(path,method,{},true,true),[section])
    assert.equal(apiRights(path,'POST',{}),null)
  }
})

test('migration accepts only valid browser entries and retains unreadable ones locally',()=>{
  const secret={name:'private',values:{...values,dtmfSequence:'123'}}
  const raw=JSON.stringify([cdr,secret])
  const result=legacyTemplates(raw,'cdr',false)
  assert.deepEqual(result.valid,[cdr])
  assert.equal(result.invalid,1)
  assert.deepEqual(JSON.parse(result.remainder!),[secret])
  assert.equal(legacyTemplates(result.remainder!,'cdr',false).valid.length,0)
  assert.equal(legacyTemplates('corrupt','charts',false).remainder,'corrupt')
  assert.deepEqual(legacyTemplates(JSON.stringify([chart]),'charts',false).valid,[chart])
})
