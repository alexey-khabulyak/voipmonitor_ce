import test from 'node:test'
import assert from 'node:assert/strict'
import type { Kysely } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { sipColumns } from '../shared/sipFlow.ts'
import { sipGroupLabels, nativeCdrGroup, nativeGroupOptions, resolveNativeGroups, seriesGroups } from '../server/utils/native-cdr-groups.ts'
import { groupSource } from '../shared/directories.ts'
import { cdrChartRequest } from '../shared/cdrCharts.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { callFilters } from '../server/utils/filters.ts'
import { defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'
import { maskedFiltersAllowed } from '../shared/cdrMask.ts'

const raw = {id: 7, name: 'Group', side: null, members: '500,501%\r\nR(^50[01]$)'}
const number = nativeCdrGroup('number', raw)!
const domain = nativeCdrGroup('domain', {...raw, side:2, members:'lab.example,%.example'})!

test('native number and domain selectors keep type, prefix and side without disclosing members', () => {
  const long=nativeCdrGroup('number',{...raw,members:'1,'.repeat(12)+'2'})!
  assert.equal(long.entries.length,13)
  assert.equal(long.entries.at(-1),'2%')
  assert.deepEqual(nativeGroupOptions([long])[0]?.entries,[])
  assert.deepEqual(number.entries, ['500%', '501%', 'R(^50[01]$)'])
  assert.deepEqual(domain.entries, ['lab.example', '%.example'])
  assert.deepEqual(nativeGroupOptions([number,domain]), [
    {id:'gui:number:7', name:'Group', kind:'number', side:0, entries:[]},
    {id:'gui:domain:7', name:'Group', kind:'domain', side:2, entries:[]},
  ])
  for (const members of ['500,R((a+)+)', '500,!123', '500,', '%500', '5%0','R(.*.*)', '', null, '1,'.repeat(512)+'2']) {
    assert.equal(nativeCdrGroup('number', {...raw,members}), null)
  }
  assert.equal(nativeCdrGroup('domain',{...raw,side:3,members:'lab.example'}),null)
  assert.equal(nativeCdrGroup('domain',{...raw,members:'lab.example,R(.*)'}),null)
  const filters = {callerGroup:number.id, calledDomainGroup:domain.id}
  const link = viewFragment({...defaultQuery,...filters},[])
  assert.equal(callFilters.parse(parseJournalLink(link)?.query).callerGroup, number.id)
  assert.equal(maskedFiltersAllowed(filters),false)
  for(const callerGroup of [domain.id,'gui:number:0','gui:number:07','gui:number:7,8'])
    assert.equal(callFilters.safeParse({callerGroup}).success,false)
})

test('native IP and UA groups keep masks and case-insensitive patterns distinct from numbers',()=>{
  const ip=nativeCdrGroup('ip',{...raw,members:'192.0.2.0/30,198.51.100.1'})!
  const ua=nativeCdrGroup('ua',{...raw,members:'Phone%\nR(^Soft$)'})!
  assert.deepEqual(ip.entries,['192.0.2.0/30','198.51.100.1'])
  assert.deepEqual(ua.entries,['Phone%','R(^Soft$)'])
  assert.equal(nativeCdrGroup('ip',{...raw,members:'192.0.2.1,invalid'}),null)
  assert.equal(nativeCdrGroup('ua',{...raw,members:'Phone,R((x+)+)'}),null)
  assert.equal(nativeCdrGroup('ua',{...raw,members:'Phone,!Other'}),null)
  const filters={sourceGroup:ip.id,uaBGroup:ua.id}
  const link=viewFragment({...defaultQuery,...filters},[])
  assert.equal(callFilters.parse(parseJournalLink(link)?.query).uaBGroup,'gui:ua:7')
  assert.equal(callFilters.safeParse({sourceGroup:ua.id}).success,false)
  assert.equal(maskedFiltersAllowed(filters),false)
})

test('native direction resolves all SIP IP roles once including groups outside the selected filter',async()=>{
  const carrier=nativeCdrGroup('ip',{...raw, members:'192.0.2.0/29',trunk:1,server:0})!
  const pbx=nativeCdrGroup('ip',{...raw, id:8, members:'198.51.100.1',trunk:null,server:1})!
  assert.equal(nativeCdrGroup('ip',{...raw,members:'192.0.2.1',trunk:5,server:0}),null)
  assert.equal(carrier.trunk,true)
  assert.equal(nativeCdrGroup('ip',{...raw, members:'192.0.2.1',trunk:1})?.trunk,true)
  assert.equal(pbx.server,true)
  assert.equal(pbx.trunk,false)
  assert.ok(!('server' in nativeGroupOptions([pbx])[0]!))
  const db={} as Kysely<Schema>
  const seen:string[]=[]
  const selected=await resolveNativeGroups(db,[{sourceGroup:carrier.id},{callDirection:'inbound'}],
    async (_db, kind, ids, mode)=>{
      assert.equal(ids,undefined)
      assert.equal(mode,'roles')
      seen.push(kind)
      return [carrier,pbx]
    },true)
  assert.deepEqual(seen,['ip'])
  assert.deepEqual([...selected!.keys()],[carrier.id,pbx.id])
  await assert.rejects(resolveNativeGroups(db,[{callDirection:'unknown'}],async()=>[],true),{statusCode:409})
})

test('SIP history combines columns only for different participants and retains raw packet endpoints',()=>{
  const network=nativeCdrGroup('ip',{...raw, members:'192.0.2.0/29,198.51.100.1'})!
  const overlap=nativeCdrGroup('ip',{...raw, id:8, members:'192.0.2.4'})!
  const a='192.0.2.1:5060', b='198.51.100.1:5061', peer='203.0.113.1:5060'
  const packets=[{from:a,to:peer},{from:peer,to:b}]
  const labels=sipGroupLabels([network,overlap],new Set([a,b,peer,'192.0.2.4:5060','192.0.2.8:5060']))!
  assert.deepEqual(Object.keys(labels),[a,b])
  const grouped=sipColumns(packets,labels)
  assert.deepEqual(grouped.nodes.map(n=>n.group??n.address),['Group',peer])
  assert.deepEqual(grouped.pairs,[{start:network.id,end:peer},{start:peer,end:network.id}])
  assert.deepEqual(sipColumns(packets).nodes.map(n=>n.address),[a,peer,b])
  const local=sipColumns([...packets,{from:a,to:b}],labels)
  assert.deepEqual(local.nodes.map(n=>n.group??n.address),['Group',peer,a,b])
  assert.deepEqual(local.pairs.at(-1),{start:a,end:b})
  assert.equal(sipGroupLabels([network],new Set([peer])),undefined)
  assert.equal(sipGroupLabels([],new Set([a])),undefined)
  assert.deepEqual(packets,[{from:a,to:peer},{from:peer,to:b}])
})

test('native CDR applies groups to all alternatives and fails closed on stale, wrong-side or local keys',async () => {
  const db = {} as Kysely<Schema>
  const read = async (_db: Kysely<Schema>, kind: 'number'|'domain'|'ip'|'ua', ids?: number[]) =>
    [domain,number].filter(g=>g.kind===kind && ids?.includes(7))
  const filters = [{callerGroup:number.id},{calledDomainGroup:domain.id}]
  const groups = await resolveNativeGroups(db, filters, read)
  assert.equal(groups?.get(domain.id)?.side,2)
  assert.equal(groups?.get(number.id)?.kind,'number')
  assert.equal(await resolveNativeGroups(db,[{}]),undefined)
  for(const invalid of [{callerDomainGroup:domain.id},{calledGroup:'gui:number:8'},
    {callerGroup:'00000000-0000-4000-8000-000000000000'}, {summaryGroupA:'other'}, {callDirection:'in'}])
    await assert.rejects(resolveNativeGroups(db,[...filters,invalid],read),{statusCode:409})
  const path = '/api/calls/codebooks'
  const actor = {provider:'voipmonitor',grants:['calls'],pending:false,id:'gui:1',name:'Test'} as const
  assert.deepEqual(apiRights(path,'GET',{},true,false,{...actor,grants:['calls']}),['calls'])
  assert.equal(apiRights(path,'GET',{},false,true,{...actor,grants:['calls']}),null)
  assert.equal(apiRights(path,'PUT',{},false,false,{...actor,grants:['calls']}),null)
  assert.equal(apiRights(path,'GET',{}),null)
})

test('native profiles take chart and CDR groups from GUI codebooks and never from the local directory file',async()=>{
  const native={provider:'voipmonitor',grants:['calls','charts','directories']}
  assert.equal(groupSource(native),'native')
  assert.equal(groupSource({...native,grants:['calls']}),'native')
  // Without CDR access, with Simple CDR or a number mask there is no codebook selector and no local request either.
  assert.equal(groupSource({...native,grants:['charts','directories']}),null)
  assert.equal(groupSource({...native,nativeActions:{simpleCdr:true}}),null)
  assert.equal(groupSource({...native,numberMask:{keep:2}}),null)
  assert.equal(groupSource({provider:undefined,grants:['calls','directories']}),null)
  assert.equal(groupSource({grants:['calls']}),null)
  assert.equal(groupSource(null),null)
  assert.equal(apiRights('/api/directories','GET',{options:'1'},false,false,
    {provider:'voipmonitor',grants:['directories'],pending:false,id:'gui:1',name:'Test'}),null)

  // The chart accepts the same group keys as the CDR filter, for the base selection and for series.
  const period={from:'2026-12-01T00:00:00Z',to:'2026-12-01T06:00:00Z'}
  for(const key of ['gui:ip:1','00000000-0000-4000-8000-000000000000']) {
    assert.equal(cdrChartRequest.safeParse({...period,sourceGroup:key,comparisons:[{destinationGroup:key}]}).success,true)
  }
  for(const key of ['gui:number:1','gui:ip:0','gui:ip:1,2','ip:1'])
    assert.equal(cdrChartRequest.safeParse({...period,sourceGroup:key}).success,false)

  const db={} as Kysely<Schema>
  const carrier=nativeCdrGroup('ip',{...raw,members:'192.0.2.0/29',trunk:1,server:0})!
  const pbx=nativeCdrGroup('ip',{...raw,id:8,members:'198.51.100.1',trunk:0,server:1})!
  const calls:(string|undefined)[]=[]
  const read=async(_db:Kysely<Schema>,kind:'number'|'domain'|'ip'|'ua',ids?:number[],mode?:'sipHistory'|'roles')=>{
    calls.push(mode)
    return [carrier,pbx].filter(g=>g.kind===kind && (!ids || ids.includes(Number(g.id.split(':')[2]))))
  }
  // The base filter and each series are resolved together.
  const plain=await seriesGroups(db,{sourceGroup:carrier.id},[{destinationGroup:pbx.id},{sourceGroup:carrier.id}],read)
  assert.deepEqual([...plain!.keys()].sort(),[carrier.id,pbx.id])
  assert.deepEqual(calls,[undefined])
  // A base direction filter keeps reading every trunk role.
  const directed=await seriesGroups(db,{callDirection:'inbound',nativeTrunks:{}},[{destinationGroup:pbx.id}],read)
  assert.equal(calls.at(-1),'roles')
  assert.ok(directed!.has(carrier.id) && directed!.has(pbx.id))
  // A local group key or a removed codebook must fail instead of widening the series.
  await assert.rejects(seriesGroups(db,{},[{sourceGroup:'00000000-0000-4000-8000-000000000000'}],read),{statusCode:409})
  await assert.rejects(seriesGroups(db,{},[{sourceGroup:'gui:ip:99'}],read),{statusCode:409})
})

test('group summaries and drill-down use the same complete GUI IP group list',async()=>{
  const read=async (_db:unknown,kind:string,ids?:number[])=>{
    assert.equal(kind,'ip')
    assert.equal(ids,undefined)
    return [{id:'gui:ip:3',kind:'ip' as const,name:'Office',side:0,entries:['192.0.2.1']}]
  }
  for(const filter of [{},{summaryGroupA:'Office'},{summaryGroupB:'other'}]) {
    const groups=await resolveNativeGroups(null as never,[filter],read,false,true)
    assert.equal(groups?.get('gui:ip:3')?.name,'Office')
  }
})
