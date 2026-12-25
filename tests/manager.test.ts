import { collectCalls } from '../server/utils/live-calls.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRegistrations } from '../server/utils/registration-data.ts'
import { archiveOffsets, managerRegisters, managerRecording, fetchSpool, managerText, spoolPath, spoolStem, type Endpoint } from '../server/utils/manager.ts'
import { nativeRegistrySchema, runtimeSensors, forCall } from '../server/utils/sensors.ts'
import { configuredManager, mediaEndpoint, managerKeyReader, managerPair } from '../server/utils/native-manager.ts'

test('GUI Manager connects with only a registry address and a shared database key',async()=>{
  await withManager(Buffer.from('2026.11.0'),async ep=>{
    if(!('key' in ep)) throw Error('Missing fixture credentials')
    const {host,port,iv}=ep
    const key=Buffer.concat([Buffer.from(ep.key,'base64'),randomBytes(16)]).toString('base64')
    const read=async()=>managerPair([{content:JSON.stringify({key,iv})}])
    const endpoint=configuredManager({host,port},read)
    assert.equal(await managerText(endpoint,'getversion'),'2026.11.0')
    assert.deepEqual(JSON.parse(JSON.stringify(endpoint)),{host,port})
    assert.throws(()=>configuredManager({host,port,enabled:false},read))
    assert.throws(()=>configuredManager({host,port:0},read))
    for(const missing of [async()=>undefined,async()=>managerPair([{content:'private'}])])
      await assert.rejects(managerText(configuredManager(ep,missing),'getversion'),/^Error: Manager credentials unavailable$/)
  })
})

test('duplicate Manager keys fail closed and live polls share one read until rotation',async()=>{
  let now=0,calls=0
  const content=JSON.stringify({key:randomBytes(16).toString('base64'),iv:randomBytes(16).toString('base64')})
  assert.throws(()=>managerPair([{content},{content}]))
  assert.equal(managerPair([]),undefined)
  const read=managerKeyReader(async()=>{calls++;return managerPair([{content}])},()=>now)
  await Promise.all([read(),read(),read()])
  assert.equal(calls,1)
  now=5000
  await read()
  assert.equal(calls,2)
})

async function withManager(reply: Buffer | ((command:string)=>Buffer|null), run: (endpoint: Endpoint) => Promise<void>, raw = false) {
  const key = randomBytes(16), iv = randomBytes(16)
  let request = ''
  const server = createServer(socket => {
    let buf = Buffer.alloc(0)
    socket.on('data', part => {
      buf = Buffer.concat([buf, part])
      if (buf.subarray(-4).toString() !== ':sea') return
      assert.equal(buf.subarray(0,12).toString(), 'aes-128-cbc:')
      const dec = createDecipheriv('aes-128-cbc', key, iv)
      request = Buffer.concat([dec.update(buf.subarray(12,-4)), dec.final()]).toString()
      const value=typeof reply==='function'?reply(request):reply
      if (value===null) return socket.end()
      if (raw) return socket.end(value)
      const enc = createCipheriv('aes-128-cbc', key, iv)
      socket.write('ae')
      const body = Buffer.concat([Buffer.from('s:'),enc.update(value),enc.final()])
      setTimeout(() => socket.end(body), 5)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  try {
    await run({ host: '127.0.0.1', port: addr.port, key: key.toString('base64'), iv: iv.toString('base64') })
  } finally { server.close() }
  return request
}

test('encrypted request, split reply and no plaintext fallback', async () => {
  const cmd = await withManager(Buffer.from('2026.11.0'), async ep => {
    assert.equal(await managerText(ep, 'getversion'), '2026.11.0')
  })
  assert.equal(cmd, 'getversion')
  for (const msg of ['2026.11.0', 'aes:truncated', 'failed aes decrypt!'])
    await withManager(Buffer.from(msg), ep => assert.rejects(managerText(ep, 'getversion')), true)
})

test('listregisters streams more than 8 MiB from the encrypted Manager',async()=>{
  const header = ['ID','calldate','state','ua']
  const agent = 'Телефон [test] " \\ ' + 'x'.repeat(220)
  const reply = Buffer.from(JSON.stringify([header,[{total:40000}],
    ...Array.from({length:40000},(_,i)=>[i,1700000000,1,agent])]))
  assert.ok(reply.length > 8*1024*1024)
  const command = await withManager(reply,async ep=>{
    const rows = await readRegistrations(managerRegisters(ep))
    assert.equal(rows.length,40000)
    assert.equal(rows[39999]!.agent,agent)
    assert.equal(rows[39999]!.id,'39999')
  })
  assert.match(command,/^listregisters /)
})

test('listregisters handles split strings and never publishes a partial reply',async()=>{
  const json = JSON.stringify([['calldate','state','ua'],[1700000000,1,'Я ] [ " \\']])
  async function* bytes(raw:string) {
    for (const n of Buffer.from(raw)) yield Buffer.from([n])
  }
  assert.equal((await readRegistrations(bytes(' '+json+'\n')))[0]!.agent,'Я ] [ " \\')
  for(const raw of [json.slice(0,-1),json+'x',json.slice(0,-1)+',]',json.replace('],[',']['),'[]','{}'])
    await assert.rejects(readRegistrations(bytes(raw)))
})

test('recording controls use the Manager hex reference, empty success and encrypted errors',async()=>{
  for (const action of ['pausecall','unpausecall'] as const) {
    const cmd=await withManager(Buffer.alloc(0),async ep=>{
      assert.equal(await managerRecording(ep,action,'4660'),true)
    },true)
    assert.equal(cmd,action+' 0x1234')
    await withManager(Buffer.from('Call id not found\n'),async ep=>{
      assert.equal(await managerRecording(ep,action,'0x1234'),false)
    })
    await withManager(Buffer.from('Bad/missing Call id\n'),ep=>assert.rejects(managerRecording(ep,action,'0x1234')))
    for (const ref of ['0x0','1\nreload','18446744073709551616'])
      await assert.rejects(managerRecording({} as Endpoint,action,ref),/Invalid/)
  }
})
test('getfile uses UTC and validates names, missing replies and binary streams', async () => {
  const date = '2026-12-17 07:04:33'
  for (const bad of ['../foo', '.', '..', 'a b', 'a\ngetversion', 'a\\b', '', 'a+b', 'a=b', 'a~b'])
    assert.throws(() => spoolPath(date,bad,'SIP'))
  // Same replacement as the sensor: every byte except letters, digits and : - . @ becomes "_".
  assert.equal(spoolStem('a1B-2.c:d@host'),'a1B-2.c:d@host')
  assert.equal(spoolStem('x+y=z~w_v/%!*;, "<>'),'x_y_z_w_v__________')
  assert.equal(spoolStem('zв€'),'z_____')
  assert.equal(spoolStem(Buffer.from('café@test','latin1')),'caf_@test')
  assert.equal(spoolStem(Buffer.from('café@test','utf8')),'caf__@test')
  assert.equal(spoolStem(Buffer.from([0x41,0x80,0xff,0x2f,0x42])),'A___B')
  assert.equal(spoolPath(date,spoolStem('../../etc/a b+c@h'),'RTP'),'2026-12-17/07/04/RTP/.._.._etc_a_b_c@h.pcap')
  const root = await mkdtemp(join(tmpdir(),'manager-test-'))
  const file = join(root,'capture')
  assert.equal(spoolPath(date+'.123456','media','SIP'),spoolPath(date,'media','SIP'))
  assert.throws(() => spoolPath(date+'.123/../','media','SIP'))
  const download = (ep: Endpoint) => fetchSpool(ep, date+'.123','call_2','SIP', file, AbortSignal.timeout(3000))
  try {
    const capture = randomBytes(240000)
    capture.writeUInt32LE(0xa1b2c3d4)
    await withManager(cmd=>Buffer.from(cmd.startsWith('file_exists ') ? 'not_exists' : 'error: cannot open file /var/spool/voipmonitor/no-file'), async ep => {
      assert.equal(await download(ep),false)
    })
    const cmd = await withManager(capture, async ep => {
      await assert.rejects(fetchSpool(ep,date,'other','SIP',file,AbortSignal.abort()),{name:'AbortError'})
      await assert.rejects(readFile(file),{code:'ENOENT'})
      assert.ok(await download(ep))
      await assert.rejects(download(ep),{code:'EEXIST'})
      assert.deepEqual(await readFile(file), capture)
    })
    assert.equal(cmd, 'getfile 2026-12-17/07/04/SIP/call_2.pcap')
    const empty = capture.subarray(0,24)
    await withManager(empty, async ep => {
      assert.ok(await fetchSpool(ep,date,'other','RTP',file + '.empty',AbortSignal.timeout(3000)))
      assert.deepEqual(await readFile(file + '.empty'), empty)
    })
  } finally { await rm(root,{recursive:true}) }
})

test('minute TAR lookup uses only expected paths, selects one member and verifies completion',async()=>{
  const date='2026-12-17 07:04:33'
  const root=await mkdtemp(join(tmpdir(),'manager-archives-'))
  const capture=randomBytes(80000)
  capture.writeUInt32LE(0xa1b2c3d4)
  const missing=Buffer.from('error: cannot open file [no such file]')
  try {
    for(const [kind,stem,ext] of [
      ['SIP','caller_2@host','.zst'],['RTP','a'.repeat(100),''],['REG','1234567890123456','.gz'],
      ['SS7','1234567890123456-1-2-3-4-5','.xz'],
    ] as const) {
      const file=join(root,kind)
      const queue=kind==='RTP'?'RTP':'SIP'
      const base='2026-12-17/07/04/'+queue+'/'+queue.toLowerCase()+'_2026-12-17-07-04.tar'
      const commands:string[]=[]
      await withManager(cmd=>{
        commands.push(cmd)
        if(cmd.startsWith('getfile ')) return missing
        if(cmd.startsWith('file_exists '))return Buffer.from('ok\n'+base+ext+':90000')
        if(cmd.startsWith('getfile_in_tar '))return capture
        return Buffer.from('OK')
      },async ep=>{
        assert.equal(await fetchSpool(ep,date,stem,kind,file,AbortSignal.timeout(3000)),true)
        assert.deepEqual(await readFile(file),capture)
      })
      assert.equal(commands.length,4)
      assert.equal(commands[1],'file_exists '+['','.zst','.gz','.xz'].map(x=>base+x).join('|'))
      const [verb,path,member,nonce,...args]=commands[2]!.split(' ')
      assert.equal(verb,'getfile_in_tar')
      assert.equal(path,base+ext)
      if(kind==='RTP')assert.match(member!,/^a{54}_hash_[a-f0-9]{32}$/)
      else assert.equal(member,stem+'.pcap')
      assert.match(nonce!,/^[a-f0-9]{32}$/)
      assert.deepEqual(args,['0','cdr','x'])
      assert.equal(commands[3],'getfile_in_tar_check_complete '+[path,member,nonce].join(' '))
    }
  } finally {await rm(root,{recursive:true})}
})

test('TAR uses complete validated offsets only for a single archive, and retries a missing indexed member',async()=>{
  for(const rows of [[],['-1'],['1','1'],['3','1'],['2 1'],['9223372036854775808'],Array.from({length:129},(_,i)=>String(i))])
    assert.equal(archiveOffsets(rows),'x')
  const root=await mkdtemp(join(tmpdir(),'tar-offsets-'))
  const base='2026-12-17/07/04/RTP/rtp_2026-12-17-07-04.tar.zst'
  const capture=Buffer.alloc(24)
  capture.writeUInt32LE(0xa1b2c3d4)
  try {
    for(const rotated of [false,true]) {
      const attempts:string[]=[]
      await withManager(cmd=>{
        if(cmd.startsWith('getfile '))return Buffer.from('error: cannot open file [no such file]')
        if(cmd.startsWith('file_exists '))return Buffer.from('ok\n'+base+':123'+(rotated?';'+base+'.1:21':''))
        if(cmd.startsWith('getfile_in_tar ')) {
          attempts.push(cmd.split(' ').at(-1)!)
          if(!cmd.endsWith(' x'))return Buffer.from('error: missing file [member]')
          return capture
        }
        return Buffer.from('OK')
      },async ep=>{
        assert.ok(await fetchSpool(ep,'2026-12-17 07:04:33','id','RTP',join(root,String(rotated)),
          AbortSignal.timeout(3000),undefined,undefined,async()=>{assert.equal(rotated,false);return ['0','9007199254740993']}))
      })
      assert.deepEqual(attempts,rotated?['x']:['0,9007199254740993','x'])
    }
  } finally {await rm(root,{recursive:true})}
})

test('TAR rejects unsafe listings, corrupt data and partial transfers, missing members stay missing',async()=>{
  const date='2026-12-17 07:04:33'
  const root=await mkdtemp(join(tmpdir(),'manager-tar-errors-'))
  const file=join(root,'pcap')
  const base='2026-12-17/07/04/SIP/sip_2026-12-17-07-04.tar'
  const missing=Buffer.from('error: cannot open file [no such file]')
  const capture=Buffer.alloc(64)
  capture.writeUInt32LE(0xa1b2c3d4)
  try {
    for(const problem of ['path','partial','bad','permission','size','absent','race','rotated','wav']){
      const commands:string[]=[]
      await withManager(cmd=>{
        commands.push(cmd)
        if(cmd.startsWith('getfile ')) return missing
        if(cmd.startsWith('file_exists '))return Buffer.from(problem==='permission'?'permission_denied':
          'ok\n'+(problem==='path'?'../../other.tar':base)+':1024'+(problem==='rotated'?';'+base+'.1:1024':''))
        if(cmd.startsWith('getfile_in_tar ')) {
          if(problem==='absent' || (problem==='rotated' && !cmd.includes('.tar.1 '))) return null
          if(problem==='race')return Buffer.from('error: missing file ['+base+']')
          return problem==='bad'?Buffer.alloc(48):capture
        }
        return Buffer.from(problem==='rotated' && cmd.includes('.tar.1 ')?'OK':'uncomplete')
      },async ep=>{
        const job=fetchSpool(ep,date,'test',problem==='wav'?'AUDIO':'SIP',file,AbortSignal.timeout(3000),problem==='size'?55:500)
        if(problem==='rotated'){
          assert.equal(await job,true)
          assert.deepEqual(await readFile(file),capture)
          await rm(file)
        }else{
          if(['absent','race','wav'].includes(problem)) assert.equal(await job,false)
          else await assert.rejects(job)
          await assert.rejects(readFile(file),{code:'ENOENT'})
        }
      })
      if(problem==='wav')assert.equal(commands.length,1)
      if(problem==='path'||problem==='permission') assert.equal(commands.length,2)
    }
  } finally {await rm(root,{recursive:true})}
})

test('unassigned, unknown or disabled sensors never fall back to another Manager', () => {
  const sensor = { id: 1, host:'192.0.2.1',port:5029, name:'main', enabled:true }
  const second = { ...sensor,id:2,host:'192.0.2.2' }
  const sensors = [second,sensor]
  assert.equal(forCall(sensors,null),undefined)
  assert.equal(forCall([sensor],null),undefined)
  assert.equal(forCall(sensors,1),sensor)
  assert.equal(forCall(sensors,2),second)
  assert.equal(forCall(sensors,3),undefined)
  assert.equal(forCall([{...sensor,enabled:false}],1),undefined)
  assert.ok(nativeRegistrySchema.safeParse({revision:1,sensors}).success)
  for(const item of [{...second,id:1},{...second,host:sensor.host},{...second,host:'invalid host'},{...second,key:'secret'}])
    assert.equal(nativeRegistrySchema.safeParse({revision:1,sensors:[sensor,item]}).success,false)
})

test('a capture that keeps arriving outlives the stall limit, a silent sensor does not', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'spool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const key = randomBytes(16), iv = randomBytes(16)
  const pcap = Buffer.concat([Buffer.from('d4c3b2a1020004000000000000000000ffff000001000000','hex'), Buffer.alloc(4096, 7)])
  let silent = false
  const server = createServer(socket => {
    socket.on('error', () => {})
    socket.once('data', () => {
      const enc = createCipheriv('aes-128-cbc', key, iv)
      const body = Buffer.concat([Buffer.from('aes:'), enc.update(pcap), enc.final()])
      let sent = 0
      // Four slices, each well inside the limit, the whole reply well outside it.
      const step = () => {
        if (silent && sent) return
        socket.write(body.subarray(sent, sent += 1100))
        if (sent >= body.length) return socket.end()
        setTimeout(step, 60)
      }
      step()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close() })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const endpoint = { host: '127.0.0.1', port: addr.port, key: key.toString('base64'), iv: iv.toString('base64') }
  const fetch = (name: string) => fetchSpool(endpoint, '2026-12-17 10:00:00', 'call', 'SIP', join(dir, name),
    AbortSignal.timeout(5000), 1024 * 1024, 150)
  assert.equal(await fetch('slow.pcap'), true)
  assert.deepEqual(await readFile(join(dir, 'slow.pcap')), pcap)
  silent = true
  await assert.rejects(fetch('silent.pcap'), /Manager timeout/)
})

test('native Manager defaults never reinterpret a numbered, disabled or ambiguous sensor',()=>{
  const a={id:7,name:'A',host:'a.example.test',port:5029,enabled:true}
  const b={...a,id:9,host:'192.0.2.9'}
  const empty=runtimeSensors([],null)
  assert.equal(empty.fallback,undefined)
  assert.equal(empty.sensors.length,0)
  assert.equal(runtimeSensors([a,b],null).fallback,undefined)
  assert.equal(runtimeSensors([a],null).fallback,a)
  assert.equal(runtimeSensors([a],undefined).fallback,undefined)
  assert.equal(runtimeSensors([{...a,enabled:false}],null).fallback,undefined)
  assert.equal(runtimeSensors([{...a,enabled:false}],{...a,id:0}).fallback,undefined)
  const explicit=runtimeSensors([a,b],{...a,id:0})
  assert.equal(explicit.sensors.length,2)
  assert.equal(forCall(explicit.sensors,null,explicit.fallback),a)
  assert.equal(forCall(explicit.sensors,0,explicit.fallback),a)
  assert.equal(forCall(explicit.sensors,9,explicit.fallback),b)
  assert.equal(forCall(explicit.sensors,8,explicit.fallback),undefined)
  const unnamed=runtimeSensors([b],{...a,id:0})
  assert.equal(unnamed.fallback?.id,0)
  assert.equal(unnamed.sensors.length,2)
  const valid=(sensors:typeof a[])=>nativeRegistrySchema.safeParse({revision:1,sensors}).success
  assert.ok(valid([a,b]))
  assert.equal(valid([a,{...b,host:a.host.toUpperCase()}]),false)
  for(const host of ['127.1','0x7f000001','127.0.0.01','300.0.0.1','::1','https://server','a_b','a..b','-bad','bad:1','x/y',' '])
    assert.equal(valid([{...a,host}]),false,host)
})

test('the native registry reaches an unnumbered DNS Manager for live calls, SIP and audio',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'default-manager-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const header=['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum']
  const live=Buffer.from(JSON.stringify([header,['ref',1700000000,'101','202',20,10,200]]))
  const sip=Buffer.alloc(64),audio=Buffer.alloc(128)
  sip.writeUInt32LE(0xa1b2c3d4)
  audio.write('RIFF')
  audio.write('WAVE',8)
  await withManager(command=>command==='listcalls {"zip":"no"}'?live:command.endsWith('.wav')?audio:sip,async ep=>{
    if(!('key' in ep)) throw Error('missing test credentials')
    const registry=runtimeSensors([],{id:0,host:'localhost',port:ep.port,enabled:true,name:'Test'})
    const sensor=forCall(registry.sensors,null,registry.fallback)!
    assert.equal(sensor.id,0)
    assert.equal(JSON.stringify(registry).includes(ep.key),false)
    const endpoint=configuredManager(sensor,async()=>ep)
    const snapshot=await collectCalls(registry.sensors,()=>managerText(endpoint,'listcalls'))
    assert.equal(snapshot.status.available,1)
    assert.match([...snapshot.calls.keys()][0]!,/^0-[a-f0-9]{24}$/)
    const pinned=await mediaEndpoint(endpoint)
    assert.equal(pinned.host,'127.0.0.1')
    for(const kind of ['SIP','AUDIO'] as const) {
      const file=join(dir,kind)
      assert.ok(await fetchSpool(pinned,'2026-12-17 07:04:00','test',kind,file,AbortSignal.timeout(3000)))
      assert.deepEqual(await readFile(file),kind==='SIP'?sip:audio)
    }
  })
})
