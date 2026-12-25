import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLiveCalls } from '../server/utils/live-calls.ts'
import { audioChunk, playSensorStream, streamLiveAudio } from '../server/utils/live-audio.ts'
import { liveCodec } from '../server/utils/live-details.ts'
import { managerAudio } from '../server/utils/manager.ts'

test('live listening uses the client address for audit only and still requires a connected call',async()=>{
  let attempts=0
  const endpoint={host:'127.0.0.1',port:1,credentials:async()=>{
    attempts++
    throw new Error('test stops before opening a socket')
  }}
  const call=(seconds:number)=>parseLiveCalls(JSON.stringify([
    ['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum'],
    ['123',1797535075,'1001','1002',8,seconds,seconds?200:180]
  ]),{id:1,name:'Test'}).rows[0]!
  const signal=new AbortController().signal
  for(const ip of ['192.0.2.42','198.51.100.8','2001:db8::1']) {
    await streamLiveAudio(endpoint,call(1),ip,signal,()=>assert.fail())
  }
  assert.equal(attempts,3)
  for(const row of [call(0),{...call(1)}]) {
    assert.equal(await streamLiveAudio(endpoint,row,'192.0.2.42',signal,()=>assert.fail()),'unavailable')
  }
  assert.equal(attempts,3)
})

test('live listening requires compatible G.711 media',()=>{
  assert.equal(liveCodec(8,8,true),'PCMA')
  assert.equal(liveCodec(0,0,true),'PCMU')
  assert.equal(liveCodec(-1,-1,false),'no-rtp')
  for(const [a,b] of [[0,8],[18,18],[111,111],[-1,0]]) assert.equal(liveCodec(a,b,true),'unsupported')
  assert.equal(audioChunk(Buffer.from('information: wait for data')),null)
  assert.equal(audioChunk(Buffer.from('error: call not found')),'ended')
  assert.equal(audioChunk(Buffer.alloc(799)),'unavailable')
})
test('invalid manager audio arguments never reach the socket',async()=>{
  const ep={host:'127.0.0.1',port:1,key:'',iv:''}
  await assert.rejects(managerAudio(ep,'listen','0x1234','x'.repeat(20)),/Invalid audio session/)
  await assert.rejects(managerAudio(ep,'listen','1\nlisten','a'.repeat(16)),/Invalid audio session/)
  await assert.rejects(managerAudio(ep,'listen','18446744073709551616','a'.repeat(16)),/Invalid reference/)
})
test('listen verifies the leg before and after start and always releases the worker', async()=>{
  const events:string[]=[]
  const ctrl=new AbortController()
  let chunks=0
  const command=async (action:string)=>{
    events.push(action)
    return action==='listen'?Buffer.from('success'):Buffer.alloc(800)
  }
  const outcome=await playSensorStream(command,async()=>{events.push('verify');return 'PCMU'},bytes=>{
    chunks++
    assert.equal(bytes.length,800)
    ctrl.abort()
  },ctrl.signal,1)
  assert.equal(chunks,1)
  assert.equal(outcome,'stopped')
  assert.deepEqual(events,['verify','listen','verify','readaudio','listen_stop'])
  events.length=0
  const signal=new AbortController().signal
  assert.equal(await playSensorStream(command,async()=>events.length?'ended':'PCMA',()=>assert.fail(),signal),'ended')
  assert.deepEqual(events,['listen','listen_stop'])
  events.length=0
  assert.equal(await playSensorStream(command,async()=>'unsupported',()=>assert.fail(),signal),'unsupported')
  assert.deepEqual(events,[])
})
test('no frames after stop during read, or after loss of the call',async()=>{
  for (const abort of [true,false]){
    const ctrl=new AbortController()
    let released=0
    const result=await playSensorStream(async action=>{
      if(action==='listen')return Buffer.from('call already listening')
      if(action==='listen_stop')released++
      if(abort)ctrl.abort()
      return abort ? Buffer.alloc(800) : Buffer.from('error: call not found')
    },async()=>'PCMA',()=>assert.fail(),ctrl.signal,1)
    assert.equal(result,abort?'stopped':'ended')
    assert.equal(released,1)
  }
})
test('a sensor that cannot confirm the stop does not replace the reason the stream ended',async()=>{
  const events:string[]=[]
  const command=async (action:string)=>{
    events.push(action)
    if (action==='listen_stop') throw new Error('Manager timeout')
    return Buffer.from('success')
  }
  const signal=new AbortController().signal
  assert.equal(await playSensorStream(command,async()=>events.length?'ended':'PCMA',()=>assert.fail(),signal),'ended')
  assert.deepEqual(events,['listen','listen_stop','listen_stop'])
})
