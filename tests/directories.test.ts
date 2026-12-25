import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { directoryChange, directoryData, directoryKeys } from '../shared/directories.ts'
import { directoryView, resolveDirectories } from '../server/utils/directories.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { availableRights } from '../shared/access.ts'
import { maskedFiltersAllowed } from '../shared/cdrMask.ts'
import { defaultQuery, viewFragment, parseJournalLink } from '../shared/cdrLinks.ts'
import { readTemplates, serializeTemplates } from '../shared/cdrTemplates.ts'

const ips = { name:'Trunks', kind:'ip' as const, entries:['192.0.2.0/24','198.51.100.1'] }
const phones = { name:'Team', kind:'number' as const, entries:['+7495%','001','*123#'] }

test('directory entries reject invalid networks, duplicates, wildcards and extra fields', () => {
  for (const entries of [['192.0.2.1/24'], ['1.2.3.4','1.2.3.4/32'], ['::1'], ['1.2.3.4/33'], []])
    assert.equal(directoryData.safeParse({ ...ips,entries }).success,false)
  for (const entries of [['%'], ['+1%2'], ['1_'], [' 001','001'], Array.from({length:101},(_,i)=>String(i))])
    assert.equal(directoryData.safeParse({ ...phones,entries }).success,false)
  assert.ok(directoryData.safeParse(ips).success)
  assert.ok(directoryData.safeParse(phones).success)
  assert.ok(!directoryChange.safeParse({ revision:1, data:null }).success)
  assert.ok(!directoryChange.safeParse({ revision:1, data:{ ...phones,id:'1' } }).success)
})

test('domain groups accept SIP hosts, reject ambiguous input and compare canonical names', () => {
  const valid = { kind:'domain' as const,name:'PBXs',entries:['Example.org.','pbx','192.0.2.1','xn--e1afmkfd.xn--p1ai'] }
  assert.ok(directoryData.safeParse(valid).success)
  const longest = ['a'.repeat(63),'b'.repeat(63),'c'.repeat(63),'d'.repeat(61)].join('.')
  assert.ok(directoryData.safeParse({ ...valid,entries:[longest+'.'] }).success)
  for (const host of ['example.org','EXAMPLE.ORG.','192.0.2.1.', 'example.org..', '.example.org','sip:example.org',
    'me@example.org','example.org:5060','192.0.2.0/24','192.0.2.999','::1','*.example.org','bad_host','-bad.test',
    'foo%','foo/bar','a b','a'.repeat(64)+'.org',longest+'a','пример.рф']) {
    assert.ok(!directoryData.safeParse({ ...valid,entries:[...valid.entries,host] }).success,host)
  }
})

test('User-Agent groups preserve complete device strings, keep notes private and reject empty or duplicate masks',()=>{
  const data={kind:'ua' as const,name:'Devices',note:'Office',entries:['Phone 1 (SIP, UDP)','Model/32','Model','PBX%','a'.repeat(512)]}
  assert.deepEqual(directoryData.parse(data),data)
  for(const entry of ['%', ' %  % ', 'phone 1 (sip, udp)', 'Pbx%%', 'a'.repeat(513),'Phone\nOne','Bad\tValue','x\u2028y'])
    assert.equal(directoryData.safeParse({...data,entries:[...data.entries,entry]}).success,false)
  assert.equal(directoryData.safeParse({...data,note:'bad\nnote'}).success,false)
  assert.equal(directoryData.safeParse({...phones,note:'not a UA group'}).success,false)
  const id='10aaf503-7152-464c-854a-b410f5f2e20b'
  const read=()=>({revision:1,rows:[{id,...data}]})
  const filters={uaAGroup:id,uaBGroup:id}
  assert.deepEqual(directoryView(read(),true).rows,[{id,kind:'ua',name:'Devices',entries:[]}])
  const link=viewFragment({...defaultQuery,...filters},[])
  assert.equal(parseJournalLink(link)?.query.uaBGroup,id)
  const saved=serializeTemplates([{name:'office',values:{...filters,hours:24,number:'',sip:'all'}}])
  assert.equal(readTemplates(saved).items[0]?.values.uaAGroup,id)
  assert.deepEqual(resolveDirectories([{},filters],['directories'],read)?.get(id),read().rows[0])
  assert.throws(()=>resolveDirectories([{calledDomainGroup:id}],['directories'],read),{statusCode:409})
  assert.throws(()=>resolveDirectories([filters],['directories'],()=>({revision:2,rows:[]})),{statusCode:409})
})

test('domain filters keep IDs through links and templates and reject missing or wrong group types', () => {
  const id = '536001db-b4bd-4c3b-8b5a-c27d097deee2'
  const group = { kind:'domain' as const,name:'PBX',entries:['pbx.example.org'],id }
  const filters = { callerDomainGroup:id,calledDomainGroup:id }
  const saved = serializeTemplates([{ name:'domains',values:{ ...filters,hours:24,number:'',sip:'all' } }])
  const values = readTemplates(saved).items[0]!.values
  const link = parseJournalLink(viewFragment({ ...defaultQuery,...filters },[]))!
  assert.equal(link.query.calledDomainGroup,id)
  assert.equal(values.callerDomainGroup,id)
  const read = () => ({ revision:1,rows:[group] })
  assert.equal(resolveDirectories([values,link.query],['directories'],read)?.get(id),group)
  assert.throws(() => resolveDirectories([{callerGroup:id}],['directories'],read),{ statusCode:409 })
  assert.throws(() => resolveDirectories([filters],['directories'],()=>({revision:2,rows:[]})),{ statusCode:409 })
})

test('IP roles stay private, directions reuse one snapshot for filters, templates and columns',()=>{
  const id='536001db-b4bd-4c3b-8b5a-c27d097deee2'
  const group={...ips,id,trunk:true,server:false}
  assert.ok(directoryData.safeParse({...ips,trunk:true,server:true}).success)
  assert.equal(directoryData.safeParse({...phones,server:true}).success,false)
  assert.equal(directoryData.safeParse({...ips,trunk:'yes'}).success,false)
  const filter={callDirection:'inbound' as const}
  const snapshot={revision:1,rows:[group]}
  assert.deepEqual(directoryView(snapshot,true).rows,[{id,name:ips.name,kind:'ip',entries:[]}])
  let reads=0
  const dirs=resolveDirectories([filter,{sourceGroup:id}],['directories'],()=>{reads++;return snapshot},true)
  assert.equal(reads,1)
  assert.equal(dirs?.get(id)?.trunk,true)
  assert.throws(()=>resolveDirectories([{},filter],['calls']),{statusCode:403})
  assert.throws(()=>resolveDirectories([{}],['calls'],undefined,true),{statusCode:403})
  assert.equal(maskedFiltersAllowed({},[filter]),false)
  assert.equal(maskedFiltersAllowed({sort:'direction'}),false)
  assert.equal(parseJournalLink(viewFragment({...defaultQuery,...filter,sort:'direction'},[]))?.query.callDirection,'inbound')
  const raw=serializeTemplates([{name:'in',values:{...filter,hours:24,number:'',sip:'all'}}])
  assert.equal(readTemplates(raw).items[0]?.values.callDirection,'inbound')
})


test('directory lookup applies access policy to both common and alternate CDR filters', () => {
  assert.deepEqual(apiRights('/api/directories','GET',{}),null)
  assert.deepEqual(apiRights('/api/directories','PUT',{}),null)
  const scope = { numbers:'10%',ips:'',sensors:'',combine:'all' as const,proxy:false }
  assert.ok(availableRights(scope).includes('directories'))
  assert.ok(!availableRights(scope).includes('directoryEdit'))
  assert.ok(!availableRights({ ...scope,numberMask:'hidden' }).includes('directories'))
  for (const key of directoryKeys) {
    const filter = { [key]:'test' }
    assert.throws(() => resolveDirectories([{},filter],['calls']),{ statusCode:403 })
    assert.ok(!maskedFiltersAllowed({},[filter]))
  }
})
