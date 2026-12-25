import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createSensorMonitor, createStatusFeed, parseSensorMetrics } from '../server/utils/sensor-status.ts'

const raw=JSON.stringify({pbCountPacketDrop:'0',pbStatValues:{
  ps:{calls_new:'1'},calls:{active:'41'},traffic:{mbps_in:'1.2 Mb/s',mbps_out:'0.0 Mb/s'},
  sqlf:{cdr:'2',sip_msg:'1',cleanspool:'2',avg_delay:'0.2 s',query_count:'5'}
}})
const sensor={id:1,name:'Lab',host:'192.0.2.1',port:5029,enabled:true}
const header=['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum']

test('status accepts only Manager units and distinguishes file counts from queued rows and rates',()=>{
  assert.deepEqual(parseSensorMetrics(raw),{cps:1,drops:0,incoming:1.2,outgoing:0,queue:{unit:'files',count:5}})
  const partial=parseSensorMetrics(JSON.stringify({pbCountPacketDrop:-1,pbStatValues:{
    traffic:{mbps_in:'3 MB/s'},ps:{calls_new:''},sqlq:{R1:'0',C2:'12',SM1:'4',avg_delay_std:'0.1 s',count_std:'40 q/s'}
  }}))
  assert.deepEqual(partial,{cps:null,drops:null,incoming:null,outgoing:null,queue:{unit:'rows',count:16}})
  assert.equal(parseSensorMetrics('{}').queue,null)
  assert.equal(parseSensorMetrics('{"pbStatValues":{"sqlq":{"cloud_size":"0"}}}').queue?.count,0)
})
test('status polls only the standard Manager commands for each enabled sensor',async()=>{
  const commands:string[]=[]
  const check=createSensorMonitor(()=>({revision:1,sensors:[sensor]}),async(_,command)=>{
    commands.push(command)
    return command==='getversion' ? '2026.11.0' : command==='stats' ? raw : JSON.stringify([header])
  })
  await check()
  assert.deepEqual(commands.sort(),['getversion','listcalls','stats'])
})
test('status isolates sensor failures, counts connected legs only and never forwards call data',async()=>{
  let failed=false, limited=false
  const registry={revision:1,sensors:[sensor,{...sensor,id:2,host:'192.0.2.2'}]}
  let reads=0
  const check=createSensorMonitor(()=>registry,async (s,command)=>{
    reads++
    if (failed || s.id===2) throw Error()
    if (command==='getversion') return '2026.11.0'
    if (command==='stats') return raw
    return JSON.stringify([header,[{total:limited?4:2}],['secret',10,'private','test',2,0,401],['b',10,'private','test',2,0,200]])
  })
  const [a,b]=await Promise.all([check(),check()])
  assert.equal(reads,4)
  assert.equal(a,b)
  assert.equal(a.sensors[0]!.connected,1)
  assert.equal(a.sensors[1]!.lastSeen,null)
  assert.doesNotMatch(JSON.stringify(a),/secret|private|callreference/)
  failed=true
  const down=(await check()).sensors[0]!
  assert.ok(down.lastSeen)
  assert.equal(down.lastSeen,a.sensors[0]!.lastSeen)
  assert.deepEqual([down.version,down.metrics,down.latency,down.connected],['',null,null,null])
  failed=false
  limited=true
  const up=(await check()).sensors[0]!
  assert.equal(up.connected,null)
  assert.equal(up.metrics?.cps,1)
  registry.sensors=[{...sensor,enabled:false}]
  registry.revision++
  reads=0
  assert.equal((await check()).sensors[0]!.lastSeen,null)
  assert.equal(reads,0)
  failed=true
  registry.sensors=[{...sensor,host:'192.0.2.3'}]
  registry.revision++
  assert.equal((await check()).sensors[0]!.lastSeen,null)
})
test('status clients share a single ten second cycle with recovery and idle shutdown',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let polls=0
  const feed=createStatusFeed(async()=>{
    if (++polls===2) throw Error()
    return {revision:1,sensors:[],updated:polls}
  })
  const a:string[]=[],b:string[]=[]
  const offA=feed(frame=>a.push(frame))
  await setImmediate()
  const offB=feed(frame=>b.push(frame))
  await setImmediate()
  assert.equal(polls,1)
  assert.deepEqual(a,b)
  offA()
  t.mock.timers.tick(10000)
  await setImmediate()
  assert.equal(JSON.parse(b[1]!).snapshot,null)
  t.mock.timers.tick(10000)
  await setImmediate()
  assert.equal(JSON.parse(b[2]!).snapshot.updated,3)
  assert.equal(a.length,1)
  offB()
  t.mock.timers.tick(30000)
  await setImmediate()
  assert.equal(polls,3)
})
