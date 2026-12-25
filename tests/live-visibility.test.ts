import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { Kysely,SqliteDialect,sql,DummyDriver,MysqlAdapter,MysqlIntrospector,MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { LiveDetail, LiveUpdate } from '../shared/live.ts'
import type { Visibility } from '../shared/visibility.ts'
import { collectCalls, liveDomains, parseLiveCalls } from '../server/utils/live-calls.ts'
import { createCallFeed } from '../server/utils/live-feed.ts'
import { createDetailFeed } from '../server/utils/live-detail-feed.ts'
import { liveCdrQuery, parseLiveInfo } from '../server/utils/live-details.ts'
import { liveVisibility, numberRestriction, visibilityCondition } from '../server/utils/visibility.ts'
import { liveDistribution, liveRoutes } from '../app/utils/liveDistribution.ts'

const rule: Visibility = { sensors:'1',ips:'192.0.2.0/24',numbers:'1001, +7495%',proxy:false,combine:'all' }
const personal: Visibility = { ...rule,sensors:'',ips:'',numbers:'200%' }
const sensor = { id:1, name:'West' }
const call = {callreference:'501',calldate_num:1797535075,caller:'1001',called:'2002',duration:10,
  connect_duration:3,lastSIPresponseNum:200,callid:'one@lab',callerip:'192.0.2.255',calledip:'8.8.8.8',sipproxies:'203.0.113.1'}
const hidden = { ...call,callreference:'502',callid:'hidden@lab',caller:'9999',calledip:'9.9.9.9' }
const dump = (...rows:typeof call[]) => JSON.stringify([Object.keys(call), ...rows.map(row=>Object.values(row))])
const row = parseLiveCalls(dump(call),sensor).rows[0]!
const snapshot = (...rows:typeof call[]) => collectCalls([sensor],async()=>dump(...rows))

test('listcalls and active_call_info independently check VLAN, including zero and missing tags',()=>{
  const parsed=(vlan:unknown)=>{
    const data={...call,vlan}
    return parseLiveCalls(JSON.stringify([Object.keys(data),Object.values(data)]),sensor).rows[0]!
  }
  const vlanRule={...rule,ips:'',numbers:'',vlans:[0,34]}
  const {visible}=liveVisibility([vlanRule])
  assert.ok(visible(parsed('0')))
  assert.ok(visible(parsed(34)))
  assert.ok(!visible(row))
  for(const value of [null,'',' 0',false,12,'34.0','0x0']) assert.ok(!visible(parsed(value)))
  assert.ok(!JSON.stringify(parsed(34)).includes('vlan'))
  const either=liveVisibility([{...vlanRule,numbers:'1001',combine:'any'}]).visible
  assert.ok(either(parsed(12)))
  assert.ok(!either({...parsed(12),sensorId:2}))
  assert.ok(!either(row))
  const tagged=parsed(34)
  const read=(vlan?:number)=>parseLiveInfo(JSON.stringify({call:{...call,vlan,callercodec:8,calledcodec:8},
    sip_packets:[],rtp_streams:[{}]}),tagged,visible)
  assert.equal(read(34).audio,'PCMA')
  assert.deepEqual(read(12),{state:'unknown'})
  assert.deepEqual(read(),{state:'unknown'})
})

test('live domains are server-only and checked again for details and audio after a redirect',()=>{
  const parsed=(callerdomain:unknown,calleddomain:unknown)=>{
    const data={...call,callerdomain,calleddomain}
    return parseLiveCalls(JSON.stringify([Object.keys(data),Object.values(data)]),sensor).rows[0]!
  }
  const scope={...rule,domains:'pbx.example,192.0.2.1',messageHeaders:[{level:0,key:'custom_header_1_1',pattern:'red'}]}
  const {visible}=liveVisibility([scope])
  const allowed=parsed('else.example','PBX.example')
  assert.ok(visible(allowed))
  assert.ok(visible(parsed('192.0.2.1',null)))
  assert.ok(!JSON.stringify(allowed).includes('example'))
  for(const domain of ['sub.pbx.example','pbx.example:5060',['pbx.example'],null,''])
    assert.ok(!visible(parsed(domain,null)))
  assert.ok(!visible({...allowed,sensorId:2}))
  assert.ok(!liveVisibility([{...scope,cdrHeaders:scope.messageHeaders}]).visible(allowed))
  const either=liveVisibility([{...scope,combine:'any'}]).visible
  assert.ok(either(parsed('other.example',null)))
  assert.ok(!either(row))
  const read=(callerdomain?:string)=>parseLiveInfo(JSON.stringify({call:{...call,callerdomain,callercodec:8,calledcodec:8},
    sip_packets:[],rtp_streams:[{}]}),allowed,visible)
  assert.equal(read('pbx.example').audio,'PCMA')
  assert.deepEqual(read('else.example'),{state:'unknown'})
  assert.deepEqual(read(),{state:'unknown'})
})

const dept='custom_header_1_1', role='custom_header_1_2', fixed='custom_header__X-Fixed'
const header=(key:string,pattern:string,level=0)=>({key,pattern,level})
const taggedCall=(fields:Record<string,unknown>,duplicate?:string)=>{
  const data={...call,...fields}
  const keys=Object.keys(data), values:unknown[]=Object.values(data)
  if(duplicate) { keys.push(duplicate); values.push('other') }
  return parseLiveCalls(JSON.stringify([keys,values]),sensor).rows[0]!
}

test('Manager LIKE matches ASCII without treating SIP values or patterns as regular expressions',()=>{
  const match=(pattern:string,value:unknown)=>liveVisibility([{...rule,cdrHeaders:[header(dept,pattern)]}])
    .visible(taggedCall({[dept]:value}))
  for(const [pattern,value] of [['Red','rEd'],['r_d%','RED-123'],['%_ed','infraRED'],['%red%','infrared1'],
    ['%r_d%','Xr_d1'],['%','test'],['(red).*','(RED).*'],['r%d','r%d']] as const) assert.ok(match(pattern,value))
  for(const [pattern,value] of [['Red','redd'],['r_d%','rd'],['%_ed','ed'],['%r_d%','RED'],['r%d','red'],
    ['(red).*','red123'],['%',null],['%',''],['%',true],['%',['red']],['%','red\n'],['%','é']] as const)
    assert.ok(!match(pattern,value))
})

test('nested CDR header rules combine with other restrictions and recheck fresh active_call_info fields',()=>{
  const scope={...rule,cdrHeaders:[header(dept,'r_d%'),header(fixed,'%one%',1),header(role,'%blue')]}
  const {visible}=liveVisibility([scope])
  const values={[dept]:'Red-Team',[fixed]:'OneTwo',[role]:'staff'}
  const allowed=taggedCall(values)
  assert.ok(visible(allowed))
  assert.ok(visible(taggedCall({...values,[dept]:'red-secret'})))
  assert.ok(visible(taggedCall({...values,[fixed]:'none'})))
  assert.ok(!visible(taggedCall({...values,[fixed]:'Two'})))
  assert.ok(visible(taggedCall({...values,[dept]:'Other',[role]:'TeamBlue'})))
  assert.ok(!visible({...allowed,caller:'999'}))
  assert.ok(!visible(taggedCall(values,dept)))
  assert.doesNotMatch(JSON.stringify(allowed),/custom_header|Red-Team|OneTwo|staff/)
  const any=liveVisibility([{...scope,combine:'any'}]).visible
  assert.ok(any(taggedCall({...values,[dept]:'Other'})))
  assert.ok(any({...allowed,caller:'999',source:''}))
  assert.ok(!any({...allowed,sensorId:2}))
  assert.ok(!any(row))
  assert.ok(!any(taggedCall({...values,[fixed]:null})))
  assert.ok(!any(taggedCall(values,dept)))
  const info=(fields:Record<string,unknown>)=>parseLiveInfo(JSON.stringify({
    call:{...call,...fields,callercodec:8,calledcodec:8},sip_packets:[],rtp_streams:[{}]}),allowed,visible)
  assert.equal(info(values).audio,'PCMA')
  assert.deepEqual(info({...values,[dept]:'Other'}),{state:'unknown'})
  assert.deepEqual(info({}),{state:'unknown'})
})

test('one live poll isolates header policies and removes calls and map totals when the header changes',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const scopes=[{...rule,cdrHeaders:[header(dept,'red')]}]
  let value='red', reads=0
  const feed=createCallFeed(async()=>{
    reads++
    const data={...call,[dept]:value}
    return collectCalls([sensor],async()=>JSON.stringify([Object.keys(data),Object.values(data)]))
  })
  const frames:LiveUpdate[]=[], other:LiveUpdate[]=[], counts:number[][]=[]
  const list=feed(p=>frames.push(JSON.parse(p)),scopes,false)
  const blue=feed(p=>other.push(JSON.parse(p)),[{...rule,cdrHeaders:[header(dept,'blue')]}],false)
  const map=feed(p=>counts.push(JSON.parse(p).pairs.map((pair:{count:number})=>pair.count)),scopes,'only')
  try {
    await setImmediate()
    assert.equal(frames[0]!.rows[0]!.id,row.id)
    assert.deepEqual(other[0]!.rows,[])
    value='blue'
    t.mock.timers.tick(2000)
    await setImmediate()
    assert.equal(reads,2)
    assert.deepEqual(frames[1]!.removed,[row.id])
    assert.equal(other[1]!.rows[0]!.id,row.id)
    assert.deepEqual(counts,[[1],[]])
  } finally { map(); blue(); list() }
})

test('a change of domain alone removes the call from list and map subscriptions',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const scopes=[{...rule,domains:'pbx.example',vlans:[12]}]
  let calleddomain='pbx.example'
  const feed=createCallFeed(async()=>{
    const data={...call,calleddomain,vlan:12}
    return collectCalls([sensor],async()=>JSON.stringify([Object.keys(data),Object.values(data)]))
  })
  const frames:LiveUpdate[]=[], counts:number[][]=[]
  const list=feed(p=>frames.push(JSON.parse(p)),scopes,false)
  const map=feed(p=>counts.push(JSON.parse(p).pairs.map((pair:{count:number})=>pair.count)),scopes,'only')
  try {
    await setImmediate()
    assert.equal(frames[0]!.rows[0]!.id,row.id)
    calleddomain='other.example'
    t.mock.timers.tick(2000)
    await setImmediate()
    assert.deepEqual(frames[1]!.removed,[row.id])
    assert.deepEqual(frames[1]!.rows,[])
    assert.deepEqual(counts,[[1],[]])
  } finally { map(); list() }
})

test('live scope uses both parties, CIDR, optional proxies, AND/OR and mandatory group and sensor', () => {
  const match = (fields:Partial<Visibility>) => liveVisibility([{...rule,...fields}]).visible
  assert.ok(match({})(row))
  assert.ok(match({})({...row,caller:'101',called:'+74951234'}))
  assert.ok(!match({})({...row,caller:'10010'}))
  assert.ok(match({ips:'8.8.8.8'})(row))
  assert.ok(!match({ips:'203.0.113.1'})(row))
  assert.ok(match({ips:'203.0.113.1',proxy:true})(row))
  assert.ok(match({ips:'203.0.113.1',combine:'any'})(row))
  assert.ok(!match({sensors:'2',combine:'any'})(row))
  const both = liveVisibility([rule,personal]).visible
  assert.ok(both(row))
  assert.ok(!both({...row,called:'2010'}))
  assert.ok(!both({...row,source:''}))
  const info=(caller:string)=>parseLiveInfo(JSON.stringify({call:{...call,caller,callercodec:8,calledcodec:8},
    sip_packets:[],rtp_streams:[{}]}),row,both)
  assert.equal(info('1001').audio,'PCMA')
  assert.deepEqual(info('1002'),{state:'unknown'})
})

test('one Manager poll serves isolated snapshots, removals, places, sensor status, charts and map',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  let reads=0
  let rows=[call,hidden]
  const feed=createCallFeed(async()=>{
    reads++
    const result=await collectCalls([sensor,{id:2,name:'Secret'}],async s=>s.id===1?dump(...rows):'bad')
    result.locate=ip=>({latitude:1,longitude:1,en:ip,ru:ip})
    return result
  })
  const all:LiveUpdate[]=[], limited:LiveUpdate[]=[], second:LiveUpdate[]=[]
  const stop=feed(p=>all.push(JSON.parse(p)))
  const release=feed(p=>limited.push(JSON.parse(p)),[rule,personal])
  await setImmediate()
  const resume=feed(p=>second.push(JSON.parse(p)),[rule,personal])
  assert.deepEqual(limited,second)
  assert.equal(reads,1)
  assert.equal(all[0]!.rows.length,2)
  assert.deepEqual(all[0]!.status.failed,['Secret'])
  const initial=limited[0]!
  assert.equal(initial.rows.length,1)
  assert.deepEqual(initial.status,{sensors:[sensor],available:1,failed:[],limited:[]})
  assert.doesNotMatch(JSON.stringify(initial),/hidden@lab|9999|9\.9\.9\.9|Secret/)
  assert.equal(liveDistribution(initial.rows,'source')[0]!.count,1)
  assert.equal(liveRoutes(initial.rows,[],null).pairs.length,1)
  const poll=async()=>{ t.mock.timers.tick(2000);await setImmediate() }
  rows=[call]
  await poll()
  assert.equal(limited.length,1)
  rows=[{...call,called:'4444'}]
  await poll()
  assert.deepEqual(limited[1]!.removed,[row.id])
  assert.deepEqual(limited[1]!.rows,[])
  rows=[call]
  await poll()
  assert.equal(limited[2]!.rows[0]!.id,row.id)
  assert.equal(reads,4)
  resume();release();stop()
})

test('map permission isolates GeoIP on snapshots, late joins and changes without polling twice',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  let reads=0, lookups=0
  const place={latitude:12,longitude:10,en:'City',ru:'City'}
  const feed=createCallFeed(async()=>{
    const result=await snapshot({...call,called:String(++reads)},hidden)
    result.status.database='2026-12-01'
    result.locate=()=>{ lookups++; return place }
    result.calls.get(row.id)!.sourcePlace=place
    return result
  })
  const plain:string[]=[], full:LiveUpdate[]=[], limited:string[]=[], late:string[]=[]
  const stop=feed(p=>plain.push(p),[],false)
  const restrict=feed(p=>limited.push(p),[{...rule,numberMask:'last2'}],false)
  await setImmediate()
  assert.equal(lookups,0)
  const allow=feed(p=>full.push(JSON.parse(p)),[],true)
  const join=feed(p=>late.push(p),[],false)
  assert.deepEqual(plain,late)
  t.mock.timers.tick(2000)
  await setImmediate()
  assert.equal(reads,2)
  assert.equal(full.length,2)
  for(const frame of full){
    assert.equal(frame.status.database,'2026-12-01')
    assert.deepEqual(frame.rows[0]!.destinationPlace,place)
  }
  assert.equal(JSON.parse(plain[1]!).type,'delta')
  assert.equal(JSON.parse(limited[0]!).rows.length,1)
  assert.doesNotMatch(limited.join(''),/hidden@lab|9999|1001/)
  assert.doesNotMatch([...plain,...limited,...late].join(''),/Place|latitude|City|database/)
  join();allow();restrict();stop()
})

test('a map-only stream aggregates visible legs before sending anything to the client',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  let rows=[call,{...call,callreference:'504',callid:'other'},hidden]
  let reads=0
  const place={en:'City',ru:'City',latitude:2,longitude:10}
  const feed=createCallFeed(async()=>{
    reads++
    const result=await collectCalls([sensor,{id:2,name:'Secret'}],async s=>s.id===1?dump(...rows):'bad')
    result.locate=ip=>({...place,ip})
    return result
  })
  const raw:string[]=[], frames:string[]=[], late:string[]=[]
  const release=feed(p=>raw.push(p))
  await setImmediate()
  const stop=feed(p=>frames.push(p),[rule],'only')
  const join=feed(p=>late.push(p),[rule],'only')
  assert.deepEqual(frames,late)
  assert.equal(reads,1)
  assert.deepEqual(JSON.parse(frames[0]!),{channel:'calls.map',
    status:{sensors:[sensor],available:1,failed:[],limited:[]},
    pairs:[{sensor:1,from:null,to:place,count:2}]})
  const poll=async()=>{ t.mock.timers.tick(2000);await setImmediate() }
  rows=rows.map(r=>({...r,called:'6666'}))
  await poll()
  assert.equal(raw.length,2)
  assert.equal(frames.length,1)
  rows=[hidden]
  await poll()
  assert.deepEqual(JSON.parse(frames[1]!).pairs,[])
  assert.deepEqual(frames,late)
  assert.doesNotMatch(frames.join(''),/Secret|9\.9\.|8\.8\.|192\.0|callId|removed|6666|@lab/)
  join();stop();release()
})

test('masked snapshots and deltas share a poll but never expose hidden parties, identifiers or changes',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  let current={...call,caller:'+7495123456',called:'200102',callid:'secret@lab'}
  const feed=createCallFeed(()=>snapshot(current,hidden))
  const raw:LiveUpdate[]=[], partial:LiveUpdate[]=[], full:LiveUpdate[]=[], late:LiveUpdate[]=[]
  const group:Visibility={...rule,numberMask:'last4'}
  const scopes:Visibility[]=[group,{...personal,numberMask:'last2'}]
  const stop=feed(p=>raw.push(JSON.parse(p)))
  const release=feed(p=>partial.push(JSON.parse(p)),scopes)
  const hide=feed(p=>full.push(JSON.parse(p)),[group,{...personal,numberMask:'hidden'}])
  await setImmediate()
  const resume=feed(p=>late.push(JSON.parse(p)),scopes)
  assert.deepEqual(late,partial)
  assert.equal(raw[0]!.rows.length,2)
  assert.equal(raw[0]!.rows[0]!.caller,current.caller)
  assert.equal(raw[0]!.rows[0]!.callId,current.callid)
  const first=partial[0]!.rows[0]!
  assert.equal(partial[0]!.rows.length,1)
  assert.deepEqual([first.caller,first.called,first.callId],['****56','****02',''])
  assert.deepEqual(first.proxies,['203.0.113.1'])
  assert.equal(full[0]!.rows[0]!.caller,'****')
  assert.equal(full[0]!.rows[0]!.called,'****')
  const change=async(fields:Partial<typeof current>)=>{
    current={...current,...fields}
    t.mock.timers.tick(2000)
    await setImmediate()
  }
  await change({called:'200202'})
  assert.equal(raw.length,2)
  assert.equal(partial.length,1)
  await change({called:'200203'})
  assert.equal(partial[1]!.type,'delta')
  assert.equal(partial[1]!.rows[0]!.called,'****03')
  assert.equal(full.length,1)
  await change({lastSIPresponseNum:486,connect_duration:0})
  assert.equal(full[1]!.rows[0]!.code,486)
  await change({called:'300203'})
  assert.deepEqual(partial.at(-1)!.removed,[first.id])
  assert.deepEqual(full.at(-1)!.rows,[])
  assert.doesNotMatch(JSON.stringify([partial,full]),/secret@lab|hidden@lab|\+7495123456|"200[12]0[23]"|callreference/)
  resume();hide();release();stop()
})

test('masked detail clients share a call without sharing SIP text, audio or post-hangup numbers',async()=>{
  const active=await snapshot(call)
  const packet={time:123456,from:'192.0.2.1:5060',to:'192.0.2.2:5060',code:null,method:'INVITE',cseq:10,bytes:123}
  const candidate={ID:'15',calldate:'2026-12-17 19:17:55',caller:'+74951234567',called:'2002',duration:10,lastSIPresponseNum:200}
  const feed=createDetailFeed(async()=>({
    state:'active',audio:'PCMA',omitted:2,callId:'secret',
    packets:[packet,{...packet,method:'X-74951234567',uri:'secret'}],
  }),async()=>[{...candidate,agent:'secret'}])
  feed.observe(active)
  const subscribe=(...scopes:Visibility[])=>{
    const frames:LiveDetail[]=[]
    const stop=feed.subscribe(row.id,p=>frames.push(JSON.parse(p)),scopes)
    return {frames,stop}
  }
  const ordinary=subscribe(), partial=subscribe({...rule,numberMask:'last4'}),
    strict=subscribe({...rule,numberMask:'last4'},{...personal,numberMask:'last2'}),
    hidden=subscribe({...rule,numberMask:'hidden'})
  feed.observe(active)
  await setImmediate()
  const cached=subscribe({...rule,numberMask:'hidden'})
  assert.deepEqual(cached.frames,hidden.frames)
  assert.equal(ordinary.frames[0]?.audio,'PCMA')
  assert.equal(ordinary.frames[0]?.packets?.[1]?.method,'X-74951234567')
  feed.observe(await snapshot())
  await setImmediate()
  assert.equal(ordinary.frames[1]?.candidates?.[0]?.caller,candidate.caller)
  for(const [client,caller,called] of [[partial,'****4567','****02'],[strict,'****67','****02'],
    [hidden,'****','****'],[cached,'****','****']] as const){
    const {frames}=client
    assert.deepEqual(frames[0],{channel:'calls.info:'+row.id,state:'active',omitted:2,packets:[packet,{...packet,method:'—'}]})
    assert.deepEqual(frames[1],{channel:'calls.info:'+row.id,state:'found',candidates:[{...candidate,caller,called}],more:false})
    client.stop()
  }
  ordinary.stop()
})

test('hidden subscriptions cannot reuse another viewer’s cache or receive pending SIP after a redirect',async()=>{
  const active=await snapshot(call)
  const changed=await snapshot({...call,called:'4444'})
  const done=Promise.withResolvers<void>()
  const pending:AbortSignal[]=[]
  const feed=createDetailFeed(async (_row,signal,check)=>{
    if (check) { pending.push(signal); await done.promise }
    return {state:'active',audio:'PCMU',packets:[]}
  },async()=>assert.fail())
  const owner:LiveDetail[]=[], scoped:LiveDetail[]=[], denied:LiveDetail[]=[]
  feed.observe(active)
  const stop=feed.subscribe(row.id,p=>owner.push(JSON.parse(p)))
  feed.observe(active)
  await setImmediate()
  assert.equal(owner[0]!.audio,'PCMU')
  const refuse=feed.subscribe(row.id,p=>denied.push(JSON.parse(p)),[{...rule,sensors:'2'}])
  assert.deepEqual(denied,[{channel:'calls.info:'+row.id,state:'unknown'}])
  const release=feed.subscribe(row.id,p=>scoped.push(JSON.parse(p)),[{...rule,numberMask:'last2'},personal])
  assert.equal(scoped.length,0)
  feed.observe(active)
  feed.observe(changed)
  assert.ok(pending[0]!.aborted)
  done.resolve()
  await setImmediate()
  assert.deepEqual(scoped,denied)
  feed.observe(await snapshot())
  const more:string[]=[]
  const unsubscribe=feed.subscribe(row.id,p=>more.push(JSON.parse(p).state),[rule,personal])
  assert.deepEqual(more,['unknown'])
  unsubscribe();release();refuse();stop()
})

test('post-hangup lookup filters before LIMIT, separates permission sets and skips SQL without CDR rights',async()=>{
  const sqlite=new DatabaseSync(':memory:')
  const db=new Kysely({dialect:new SqliteDialect({database:sqlite})})
  sqlite.exec(`CREATE TABLE cdr(ID,calldate,caller,called,duration,lastSIPresponseNum,id_sensor,sipcallerip,sipcalledip);
    CREATE TABLE cdr_next(cdr_ID,calldate,"custom_header__Call-ID");`)
  for(let id=1;id<=22;id++){
    const date='2026-12-17 19:17:55'
    sqlite.prepare('INSERT INTO cdr VALUES(?,?,?,?,10,200,1,3221225984,1)').run(id,date,id===22?'1001':'5555','2002')
    sqlite.prepare('INSERT INTO cdr_next VALUES(?,?,?)').run(id,date,row.callId)
  }
  let reads=0
  const feed=createDetailFeed(async()=>({state:'active'}),async (row,scopes)=>{
    reads++
    const q=liveCdrQuery(row,scopes,'n.custom_header__Call-ID')!.compile(db)
    return sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]).map(r=>({
      ID:String(r.ID),calldate:String(r.calldate),caller:String(r.caller),called:String(r.called),duration:10,lastSIPresponseNum:200
    }))
  })
  feed.observe(await snapshot(call))
  const states:LiveDetail[]=[]
  const subscribe=(scopes:Visibility[],calls=true)=>feed.subscribe(row.id,p=>states.push(JSON.parse(p)),scopes,calls)
  const stops=[subscribe([]),subscribe([rule,personal]),subscribe([rule,personal],false)]
  feed.observe(await snapshot())
  await setImmediate()
  assert.equal(reads,2)
  assert.ok(states.some(r=>r.state==='ended' && !r.candidates && !r.more))
  assert.ok(states.some(r=>r.more && r.candidates?.length===20))
  assert.ok(states.some(r=>!r.more && r.candidates?.length===1 && r.candidates[0]?.ID==='22'))
  stops.forEach(stop=>stop())
  await db.destroy()
})

test('numbers and domains follow the stock LIKE: percent is any run, underscore is one character',()=>{
  const cases:[string,string,boolean][]=[
    ['10000','10000',true],['10000','1000',false],['1000_','10000',true],['1000_','1000',false],['1000_','100000',false],
    ['_','7',true],['_','',false],['__','7',false],['%','',true],['%','anything',true],['%%','x',true],
    ['100%','100',true],['100%','1001',true],['100%','2100',false],['%0000','10000',true],['%0000','100001',false],
    ['8~1%','8~10442039965492',true],['1_0%5','1205',true],['1_0%5','12055',true],['1_0%5','1250',false],
    ['%a_c%','xxabcxx',true],['%a_c%','xxacxx',false],['a%b%c','abc',true],['a%b%c','acb',false],['%_%','',false],['%_%','x',true],
    ['anonymous%','anonymous.invalid',true],['%.example','pbx.example',true],['%.example','pbx.example.org',false],
  ]
  for(const [pattern,value,expected] of cases) assert.equal(numberRestriction(pattern,value),expected,pattern+' ~ '+value)
  const rule={sensors:'',ips:'',numbers:'',domains:'anonymous%,pbx.example.org,sip_.example',combine:'all',proxy:false} as const
  const {visible}=liveVisibility([rule])
  const call=(domain:string)=>({sensorId:1,source:'192.0.2.1:5060',destination:'192.0.2.2:5060',caller:'100',called:'200',proxies:[],[liveDomains]:[domain]}) as never
  for(const [domain,expected] of [['Anonymous.Invalid',true],['pbx.example.org',true],['sip1.example',true],['sip12.example',false],['other.example',false]] as const)
    assert.equal(visible(call(domain)),expected,domain)
  // SQL: exact domains stay exact, masks become a binary LIKE on both sides.
  const db=new Kysely<Schema>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  const compiled=(scope:object)=>sql`select 1 where ${visibilityCondition([{sensors:'',ips:'',numbers:'',combine:'all',proxy:false,...scope} as never])!}`.compile(db)
  const domains=compiled({domains:'pbx.example.org,anonymous%'})
  assert.match(domains.sql,/hex\(lower\(`cdr`\.`caller_domain`\)\) in \(hex\(\?\)\)/)
  assert.match(domains.sql,/cast\(lower\(`cdr`\.`called_domain`\) as binary\) like cast\(\? as binary\)/)
  assert.deepEqual(domains.parameters,['pbx.example.org','anonymous%','pbx.example.org','anonymous%'])
  const numbers=compiled({numbers:'10000,1000_,%'})
  assert.equal((numbers.sql.match(/ like \?/g)??[]).length,4)
  assert.equal((numbers.sql.match(/hex\(\?\)/g)??[]).length,2)
})
