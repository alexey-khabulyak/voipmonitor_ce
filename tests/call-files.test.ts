import assert from 'node:assert/strict'
import test from 'node:test'
import { collectFiles, type BatchReport } from '../app/lib/callFiles.ts'
import { inspectCapture, mergeCaptures } from '../app/lib/pcap.ts'
import { pcapBatches } from '../server/utils/pcap-batch.ts'

const key = (n: number) => ({ caller:'101',called:'202',callId:'demo@lab',ID: String(n), calldate: '2026-12-17 10:46:43' })
const header = (snap = 65535) => {
  const b = Buffer.alloc(24)
  b.set([0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0])
  b.writeUInt32LE(snap, 16)
  b.writeUInt32LE(1, 20)
  return b
}
function frame(time: number, byte: number, length = 50) {
  const b = Buffer.alloc(16 + length, byte)
  b.writeUInt32LE(1800000000, 0)
  b.writeUInt32LE(time, 4)
  b.writeUInt32LE(length, 8)
  b.writeUInt32LE(length + 36, 12)
  return b
}
const bytes = async (blob: Blob) => Buffer.from(await blob.arrayBuffer())
const controller = new AbortController()

test('PCAP combines overlaps, stable ties, repeated frames and out-of-order input without rewriting packet headers', async () => {
  const a = frame(3,1), b = frame(3,2), c = frame(2,3), d = frame(5,4), e = frame(6,5)
  const files = await Promise.all([
    inspectCapture(new Blob([header(), d, a, c])),
    inspectCapture(new Blob([header(90000), b, b])),
    inspectCapture(new Blob([header(), e])),
  ])
  const output = await mergeCaptures(files)
  assert.deepEqual(await bytes(output), Buffer.concat([header(90000), c, a, b, b, d, e]))
})
test('PCAP handles input and output chunks, records larger than the read window and interleaving blocks', async () => {
  const packets = Array.from({length: 55}, (_, i) => frame(60-i, i, 100000))
  const extra = frame(30,99)
  const captures = await Promise.all([inspectCapture(new Blob([header(100000), ...packets])),
    inspectCapture(new Blob([header(100000), extra]))])
  const result = await mergeCaptures(captures)
  const expected = [...packets,extra].sort((a,b) => a.readUInt32LE(4) - b.readUInt32LE(4))
  assert.deepEqual(await bytes(result), Buffer.concat([header(100000), ...expected]))
})
test('PCAP rejects truncated, empty, unsupported and malformed inputs', async () => {
  const other = header()
  other.writeUInt32LE(113,20)
  const bad = frame(1,1)
  bad.writeUInt32LE(0,12)
  for (const file of [[other,frame(1,1)], [header()], [header(),frame(1,1),Buffer.alloc(1)],
    [header(),bad], [header(),frame(1000000,1)], [header(),frame(1,1).subarray(0,20)]]) {
    await assert.rejects(inspectCapture(new Blob(file)))
  }
  await assert.rejects(mergeCaptures([]))
})
test('missing files and sensors do not suppress available packets, partial captures are reported', async () => {
  const results: BatchReport[] = []
  const replies = [new Response(null,{status:404}),new Response(null,{status:503}),new Response('bad'),
    new Response(new Blob([header(),frame(1,1)]),{headers:{'X-CDR-Missing':'RTP'}})]
  const blob = await collectFiles({kind:'pcap', keys:[1,2,3,4,4].map(key)}, x=>results.push(x),
    controller.signal, async()=>replies.shift()!)
  assert.deepEqual(results.map(r=>r.included),[0,0,0,1])
  assert.deepEqual(results.map(r=>r.issue?.partial),[false,false,false,true])
  assert.equal(results[3]!.packets,1)
  assert.deepEqual(await bytes(blob!), Buffer.concat([header(),frame(1,1)]))
})
test('WAV names are unique by both CDR key parts, invalid WAV is skipped, all missing yields no file', async () => {
  const second = { ...key(1), calldate:'2026-12-17 10:46:44' }
  const wav = Buffer.alloc(48)
  wav.write('RIFF'); wav.writeUInt32LE(40,4); wav.write('WAVE',8)
  const results: BatchReport[] = []
  const zip = await collectFiles({kind:'audio',keys:[key(1),second,key(2)]},x=>results.push(x),controller.signal,
    async url=>String(url).endsWith('/batch-format') ? Response.json({format:'{date}_{time}_{caller}_{called}_{id}'}) :
      new Response(String(url).includes('/2/') ? wav.subarray(0,44) : wav))
  assert.equal(results.at(-1)!.included,2)
  const content = await bytes(zip!)
  assert.ok(content.includes('2026-12-17_10-46-43_101_202_ID1.wav') && content.includes('2026-12-17_10-46-44_101_202_ID1.wav'))
  assert.ok(!content.includes('ID2.wav'))
  const empty = await collectFiles({kind:'audio',keys:[key(3)]},()=>{},controller.signal,
    async url=>String(url).endsWith('/batch-format')?Response.json({format:'{id}'}):new Response(null,{status:415}))
  assert.equal(empty,undefined)
})
test('WAV collection reads one format per ZIP, aborts before audio on config failure', async () => {
  const input={kind:'audio' as const, keys:[key(1),key(2)]}
  const signal=new AbortController().signal
  let reads=0,files=0
  const wav=Buffer.alloc(48)
  wav.write('RIFF'); wav.writeUInt32LE(40,4); wav.write('WAVE',8)
  const zip=await collectFiles(input,()=>{},signal,async url=>{
    if(String(url).endsWith('/batch-format')) { reads++; return Response.json({format:'{callid}'}) }
    files++
    return new Response(wav)
  })
  const content=await bytes(zip!)
  assert.equal(reads,1)
  assert.equal(files,2)
  assert.ok(content.includes('demo@lab.wav') && content.includes('demo@lab (2).wav'))
  for(const response of [new Response(null,{status:503}),Response.json({format:'../bad'})]){
    await assert.rejects(collectFiles(input,()=>{},signal,async url=>{
      assert.equal(url,'/api/calls/batch-format')
      return response
    }),/batch (format|settings)/i)
  }
})
test('aborting stops the queue before the next request', async () => {
  const cancel = new AbortController()
  let calls = 0
  await assert.rejects(collectFiles({kind:'audio',keys:[key(1),key(2)]},()=>cancel.abort(),cancel.signal,
    async url=>{ if(String(url).endsWith('/batch-format')) return Response.json({format:'{id}'})
      calls++; return new Response(null,{status:404}) }),{name:'AbortError'})
  assert.equal(calls,1)
})

test('one owner cannot exhaust pending replacement batches across revisions',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const resume=pcapBatches()
  const tokens=Array.from({length:4},(_,i)=>resume('start:2','A',String(i))([]))
  assert.throws(()=>resume('start:2','A','other')([]),{statusCode:429})
  assert.ok(resume('start:2','B','other')([]))
  assert.equal(resume(tokens[0]!,'A','0')([]),'done')
  assert.ok(resume('start:2','A','other')([]))
  t.mock.timers.tick(120001)
})

const ticket='2a2ebbd4-54dd-4b54-a073-b3e723ce1310'
function processed(payload:Buffer, next:string, extra:Record<string,string>={}) {
  const file=Buffer.concat([header(),payload])
  return new Response(file,{headers:{'x-cdr-ip-revision':'3','x-cdr-ip-batch':next,
    'content-length':String(file.length),...extra}})
}

test('one IP revision for all unique legs, merge by time, partial warnings and no original requests',async()=>{
  const reports:BatchReport[]=[]
  const a=frame(5,1),b=frame(1,2),c=frame(5,3)
  const calls=[key(1),{...key(1),calldate:'2026-12-17 10:46:43.001'}]
  const file=await collectFiles({kind:'pcap-ip',keys:[...calls,key(1)],revision:3},r=>reports.push(r),
    controller.signal,async(path,init)=>{
      const i=reports.length
      const url=new URL(String(path),'http://localhost')
      assert.equal(url.pathname,'/api/calls/1/pcap-ip')
      assert.equal(url.searchParams.get('date'),calls[i]!.calldate)
      assert.equal(url.searchParams.get('revision'),'3')
      assert.equal(new Headers(init?.headers).get('x-cdr-ip-batch'),i?ticket:'start:2')
      assert.equal(init?.redirect,'error')
      return i ? processed(Buffer.concat([c,b]),'done',{'x-cdr-missing':'RTP'}) : processed(a,ticket)
    })
  assert.deepEqual(await bytes(file!),Buffer.concat([header(),b,a,c]))
  assert.equal(reports[1]?.issue?.partial,true)
  assert.equal(reports[1]?.included,2)
  assert.equal(reports[1]?.packets,3)
})

test('protected batch stops at first failure and never returns previously downloaded data',async()=>{
  const data=frame(1,1)
  for (const fail of [
    ...[401,403,404,409,413,415,422,503].map(status=>()=>new Response(null,{status})),
    ()=>new Response(Buffer.concat([header(),data])),
    ()=>processed(data,ticket,{'x-cdr-ip-revision':'4'}),
    ()=>processed(data,ticket,{'content-length':'5'}),
    ()=>processed(data,'done'),()=>processed(data,''),
    ()=>processed(data.subarray(0,-1),ticket),
    ()=>{throw new Error('network')},
  ]) {
    const reports:BatchReport[]=[]
    const file=await collectFiles({kind:'pcap-ip',revision:3,keys:[1,2,3].map(key)},r=>reports.push(r),
      controller.signal,async()=>reports.length ? fail() : processed(data,ticket))
    assert.equal(file,undefined)
    assert.equal(reports.length,2)
    assert.equal(reports[1]!.issue?.key.ID,'2')
    assert.equal(reports[1]!.issue?.partial,false)
  }
  const input={kind:'pcap-ip',keys:[key(1)],revision:0} as const
  await assert.rejects(collectFiles({...input,keys:[key(1)]},()=>{},controller.signal,async()=>assert.fail()))
  const cancel=new AbortController()
  await assert.rejects(collectFiles({kind:'pcap-ip',revision:3,keys:[key(1)]},()=>cancel.abort(),
    cancel.signal,async()=>processed(data,'done')),{name:'AbortError'})
})

test('batch continuation is single-use, private to one owner and revision, with bounded lifetime',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const resume=pcapBatches()
  for (const count of ['0','5001','01','-1','a']) assert.throws(()=>resume('start:'+count,'a','3'),{statusCode:400})
  const first=resume('start:2','a','3')([[1,10]])
  assert.throws(()=>resume(first,'b','3'),{statusCode:409})
  assert.throws(()=>resume(first,'a','4'),{statusCode:409})
  const last=resume(first,'a','3')
  assert.throws(()=>resume(first,'a','3'),{statusCode:409})
  assert.equal(last([[1,10],[2,0],[0,0]]),'done')
  const expired=resume('start:2','a','3')([[1,10]])
  t.mock.timers.tick(120001)
  assert.throws(()=>resume(expired,'a','3'),{statusCode:409})
})

test('a replacement IP or preserved product version cannot reveal another leg, in either order',()=>{
  const resume=pcapBatches()
  for(const [a,b] of [[[1,10],[10,0]],[[10,0],[1,10]],[[0,10],[10,0]],[[10,0],[0,10]]] as [number,number][][]) {
    const first=resume('start:3','a','3')([a!])
    const second=resume(first,'a','3')([[4,0]])
    assert.throws(()=>resume(second,'a','3')([b!]),{statusCode:415})
  }
})
