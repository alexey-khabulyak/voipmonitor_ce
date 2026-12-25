import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { Kysely,SqliteDialect } from 'kysely'
import { collectCalls,parseLiveCalls,sensorUnknown } from '../server/utils/live-calls.ts'
import { parseLiveInfo,liveCdrQuery } from '../server/utils/live-details.ts'
import { createDetailFeed } from '../server/utils/live-detail-feed.ts'
import type { LiveDetail } from '../shared/live.ts'

const sensor = {id:1,name:'Lab'}
const call = {callreference:'0x1234',calldate_num:1797535075,caller:'1001',called:'2010',duration:10,
  connect_duration:0,lastSIPresponseNum:180,callid:'aB7@test'}
const header = Object.keys(call)
const raw = JSON.stringify([header,Object.values(call)])
const row = parseLiveCalls(raw,sensor).rows[0]!
const pkt = {time:1797535075001000,src_ip:'192.0.2.1',src_port:'5060',dst_ip:'192.0.2.2',dst_port:'5080',
  sip:'INVITE sip:abc:secret@test SIP/2.0',sip_len:442,cseq_n:7}

test('live details allowlist, order, bounded reply and reused Manager reference',()=>{
  const read = (packets:unknown,overrides={})=>parseLiveInfo(JSON.stringify({
    call:{...call,...overrides},sip_packets:packets,rtp_streams:['secret']
  }),row)
  const frame=read([{...pkt,time:pkt.time+100,sip:'SIP/2.0 180 secret'},pkt,null])
  assert.equal(frame.omitted,1)
  assert.deepEqual(frame.packets?.map(p=>p.code ?? p.method),['INVITE',180])
  assert.equal(frame.packets?.[0]?.from,'192.0.2.1:5060')
  assert.doesNotMatch(JSON.stringify(frame),/secret|callreference|0x1234/)
  assert.equal(read('active call info is disabled').state,'disabled')
  for(const key of ['callid','calldate_num','callreference'])
    assert.equal(read([pkt],{[key]:'other'}).state,'unavailable')
  assert.equal(read(Array(501).fill(pkt)).omitted,1)
  assert.equal(parseLiveInfo('call not found',row).state,'unavailable')
})

test('CDR search by exact ID, same sensor and start time returns ambiguous candidates',async()=>{
  const sqlite=new DatabaseSync(':memory:')
  const db=new Kysely({dialect:new SqliteDialect({database:sqlite})})
  sqlite.exec(`CREATE TABLE cdr(ID,calldate,caller,called,duration,lastSIPresponseNum,id_sensor);
    CREATE TABLE cdr_next(cdr_ID,calldate,fbasename);`)
  for(const [index,[id,second,sensor]] of [
    ['aB7@test',55,1],['ab7@test',55,1],['aB7@test',55,2],['aB7@test',58,1],['aB7@test',56,1]
  ].entries()){
    const date='2026-12-17 19:17:'+second
    sqlite.prepare("insert into cdr values(?,?,'1001','2010',13,200,?)").run(index,date,sensor!)
    sqlite.prepare("insert into cdr_next values(?,?,?)").run(index,date,id!)
  }
  const query=liveCdrQuery(row)!.compile(db)
  assert.deepEqual(sqlite.prepare(query.sql).all(...query.parameters as (string|number)[]).map(r=>r.ID),[0,4])
  sqlite.prepare("insert into cdr values(?,?,'1001','2010',13,200,NULL)").run(5,'2026-12-17 19:17:55')
  sqlite.prepare("insert into cdr_next values(?,?,?)").run(5,'2026-12-17 19:17:55','aB7@test')
  const fallback=liveCdrQuery({...row,sensorId:0})!.compile(db)
  assert.deepEqual(sqlite.prepare(fallback.sql).all(...fallback.parameters as (string|number)[]).map(r=>r.ID),[5])
  assert.deepEqual(sqlite.prepare(query.sql).all(...query.parameters as (string|number)[]).map(r=>r.ID),[0,4])
  assert.equal(liveCdrQuery({...row,callId:'unknown'}),undefined)
  await db.destroy()
})

test('stale sessions do not expose another call and an unconfirmed hangup does not query CDR',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000})
  const active=await collectCalls([sensor],async()=>raw)
  const gone=await collectCalls([sensor],async()=>JSON.stringify([header]))
  let checks=0
  const feed=createDetailFeed(async()=>({state:'disabled'}),async()=>{checks++;return []})
  const states:string[]=[]
  feed.observe(active)
  const stop=feed.subscribe(row.id,p=>states.push(JSON.parse(p).state))
  feed.observe(gone)
  await setImmediate()
  t.mock.timers.tick(120001)
  feed.observe(gone)
  assert.deepEqual(states,['waiting','timeout'])
  stop()
  t.mock.timers.tick(60001)
  const release=feed.subscribe(row.id,p=>states.push(JSON.parse(p).state))
  feed.observe(gone)
  assert.equal(states.at(-1),'unknown')
  assert.equal(checks,1)
  release()
})

test('shared info subscription, partial outages, delayed CDR and unsubscribe',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000})
  const active=await collectCalls([sensor],async()=>raw)
  const down=await collectCalls([sensor],async()=>'invalid')
  const gone=await collectCalls([sensor],async()=>JSON.stringify([header]))
  let reads=0,lookups=0
  const feed=createDetailFeed(async()=>{reads++;return {state:'active',packets:[]}},async()=>{
    if (++lookups===1) return []
    return [{ID:'3',calldate:'2026-12-17 19:17:55',caller:'1001',called:'2010',duration:13,lastSIPresponseNum:200}]
  })
  const frames:LiveDetail[]=[]
  const stop=feed.subscribe(row.id,p=>frames.push(JSON.parse(p)))
  const stop2=feed.subscribe(row.id,()=>{})
  feed.observe(active)
  await setImmediate()
  assert.equal(reads,1)
  stop2()
  feed.observe(down)
  feed.observe({...gone,status:{...gone.status,limited:['Lab']}})
  assert.equal(lookups,0)
  feed.observe(gone)
  await setImmediate()
  t.mock.timers.tick(2001)
  feed.observe(gone)
  await setImmediate()
  assert.deepEqual(frames.map(f=>f.state),['active','unavailable','waiting','found'])
  stop()
  feed.observe(active)
  assert.equal(reads,1)
})

test('a failed or truncated sensor reply is not evidence that its calls ended', async()=>{
  const a={id:1,name:'a'}, b={id:2,name:'b'}
  const empty=JSON.stringify([header])
  const complete=await collectCalls([a,b],async()=>empty)
  assert.equal(sensorUnknown(complete,1),false)
  const partial=await collectCalls([a,b],async s=>{ if(s.id===2) throw Error('timeout'); return empty })
  assert.equal(sensorUnknown(partial,1),false)
  assert.equal(sensorUnknown(partial,2),true)
  // The feed substitutes this snapshot when the whole poll throws.
  assert.equal(sensorUnknown({status:{sensors:[],available:0,failed:[],limited:[]}},1),true)
  assert.equal(sensorUnknown({...complete,limitedIds:[1]},1),true)
})
