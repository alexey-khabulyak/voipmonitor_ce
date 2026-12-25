import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPrefixLookup, exportPrefixes, importPrefixes, phonePrefix, prefixChange, prefixHeader,
  prefixLimit, previewPrefix } from '../shared/phonePrefixes.ts'
import { canVisit, type Identity } from '../shared/access.ts'
import { parseJournalLink, prefixFragment } from '../shared/cdrLinks.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { auditRoute } from '../server/utils/audit-policy.ts'

const rule={prefix:'001',domain:'',name:'Office'}
const tenant={...rule,domain:'pbx.test',name:'Отдел "А", этаж 2'}
const endpoint='/api/directories/prefixes'

test('prefix lookup preserves + and zeros, checks the complete domain and prefers the longest prefix',()=>{
  const number={...rule,prefix:'0012',name:'Lab'}
  const plus={...rule,prefix:'+1'}
  const lookup=buildPrefixLookup([rule,number,plus,tenant])
  assert.equal(lookup('001'),rule)
  assert.equal(lookup('001','PBX.test.'),tenant)
  assert.equal(lookup('0019','sub.pbx.test'),rule)
  assert.equal(lookup('0012','pbx.test'),number)
  assert.equal(lookup('0012345','PBX.TEST'),number)
  assert.equal(lookup('+1234'),plus)
  for(const input of ['1','01','00','001@pbx.test','001#','****','',null]) assert.equal(lookup(input),undefined)
  assert.equal(previewPrefix(' 0017@pbx.test ',lookup).match,tenant)
  assert.equal(previewPrefix('01',lookup).invalid,false)
  for (const input of ['+','1@','@pbx.test','1@x@y','123@bad/host','*1'])
    assert.ok(previewPrefix(input,lookup).invalid)
})

test('prefix CSV round-trips Unicode, quotes, commas and text digits and rejects ambiguous or unsafe rows',()=>{
  const rows=[rule,tenant,{...rule,prefix:'+1000',domain:'192.0.2.1'}]
  assert.deepEqual(importPrefixes(exportPrefixes(rows)),rows)
  assert.deepEqual(importPrefixes(prefixHeader+'\n"001","PBX.Test.","Branch"'),[{...tenant,name:'Branch'}])
  for (const row of ['+1,,=5','001,,@foo','1,,','1,host:5060,X','1,,Label,extra','1,,X\n1,,Y',
    '1,,A\n2,domain,"bad','1,"pbx.test",X\n1,PBX.test.,Y','1.2,,X','+9%,,X'])
    assert.throws(()=>importPrefixes(prefixHeader+'\n'+row))
  for (const bad of [{prefix:'0'.repeat(41)},{prefix:'+1-2'},{domain:'-host'},{name:'a\nb'},{name:'=bad'},{extra:1}])
    assert.equal(phonePrefix.safeParse({...rule,...bad}).success,false)
  assert.equal(prefixChange.safeParse({revision:1,append:[tenant,{...tenant,domain:'PBX.test.'}]}).success,false)
  assert.equal(prefixChange.safeParse({revision:1,append:[]}).success,false)
  assert.equal(prefixChange.safeParse({revision:1,data:null}).success,false)
  assert.equal(prefixChange.safeParse({revision:1,append:[rule],data:rule}).success,false)
  assert.equal(prefixChange.safeParse({revision:1,append:Array(prefixLimit+1).fill(rule)}).success,false)
})

test('CDR links preserve literal prefixes, side and domain variants up to the hostname limit',()=>{
  const a=parseJournalLink(prefixFragment(tenant,'a'))!
  assert.equal(a.query.callerRule,'001%')
  assert.equal(a.query.domainARule,'pbx.test,pbx.test.')
  const b=parseJournalLink(prefixFragment({...rule,prefix:'+12'},'b'))!
  assert.equal(b.query.calledRule,'+12%')
  assert.equal(b.query.domainBRule,undefined)
  const domain=('a'.repeat(62)+'.').repeat(3)+'b'.repeat(63)
  const long=parseJournalLink(prefixFragment(phonePrefix.parse({...rule,domain}),'b'))!
  assert.equal(long.query.calledRule,'001%')
  assert.deepEqual(long.groups?.map(g=>g.domainBRule),[domain,domain+'.'])
})

test('prefix screen, API and audit respect directory permissions, visibility and number masking',()=>{
  const identity:Identity={id:'x',name:'tester',pending:false,grants:['directories']}
  assert.ok(canVisit(identity,'/prefixes'))
  assert.ok(!canVisit({...identity,grants:['calls']},'/prefixes'))
  assert.ok(!canVisit({...identity,restricted:true},'/prefixes'))
  assert.ok(!canVisit({...identity,numberMask:'hidden'},'/prefixes'))
  assert.deepEqual(apiRights(endpoint,'GET',{}),['directories'])
  assert.deepEqual(apiRights(endpoint,'PUT',{}),null)
  for(const method of ['GET','PUT']) {
    assert.equal(apiRights(endpoint,method,{},true),null)
    assert.equal(apiRights(endpoint,method,{},false,true),null)
  }
})
