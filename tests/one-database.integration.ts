// Linux, Node 24, from a built release with an isolated database and synthetic CDR.
// No access to production data, local WebUI stores or real Manager sockets is needed.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createCipheriv,createDecipheriv } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync,readFileSync,rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join,resolve } from 'node:path'
import type { RowDataPacket } from 'mysql2/promise'
import { createInterface } from 'node:readline'
import { header,frame,datagram,pcm,words } from './media-fixtures.ts'

assert.equal(process.platform,'linux')
assert.notEqual(process.getuid?.(),0)
const db=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^NUXT_DB_(NAME|HOST|PORT|USER|PASSWORD|CA)$/.test(k)))
assert.ok(/^vuiform[a-f0-9]{12}$/.test(db.NUXT_DB_NAME || '') && db.NUXT_DB_NAME===db.NUXT_DB_USER)
const password=process.env.VOIPUI_TEST_PASSWORD
assert.ok(password && db.NUXT_DB_HOST && db.NUXT_DB_PASSWORD && db.NUXT_DB_CA)

// Both mock daemons share the key already seeded in this disposable GUI database.
const mysql:typeof import('mysql2/promise')=createRequire(resolve('server/index.mjs'))('mysql2/promise')
const connection=await mysql.createConnection({
  host:db.NUXT_DB_HOST,port:Number(db.NUXT_DB_PORT||3306),database:db.NUXT_DB_NAME,
  user:db.NUXT_DB_USER,password:db.NUXT_DB_PASSWORD,ssl:{ca:readFileSync(db.NUXT_DB_CA),rejectUnauthorized:true},
})
const [rows]=await connection.execute<RowDataPacket[]>("SELECT content FROM `system` WHERE type='manager_key' LIMIT 2")
  .finally(()=>connection.end())
assert.equal(rows.length,1)
const pair=JSON.parse(rows[0]!.content)
const key=Buffer.from(pair.key,'base64').subarray(0,16),iv=Buffer.from(pair.iv,'base64')
const temp=mkdtempSync(join(tmpdir(),'voipui-single-'))
const managers:ReturnType<typeof createServer>[]=[]
let server:ReturnType<typeof spawn>|undefined
const time='2026-12-20 11:00:00.000'
const report={from:'2026-12-20T10:59:00Z',to:'2026-12-20T11:01:00Z'}
const fields=['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum','callid']
const folder='2026-12-20/11/00/'
const archive=folder+'SIP/sip_2026-12-20-11-00.tar.gz'
const media:string[]=[]
let connected=false,ready=true
function sip(id:number) {
  const sdp='m=audio 4001 RTP/AVP 8\r\n'
  return Buffer.concat([header,frame(1,datagram(Buffer.from('INVITE sip:1002@example.invalid SIP/2.0\r\nCall-ID: lab-'+id+'\r\nCSeq: 1 INVITE\r\nContent-Type: application/sdp\r\nContent-Length: '+sdp.length+'\r\n\r\n'+sdp)))])
}
const packet=datagram(Buffer.concat([words(0x80080001,160,17),Buffer.alloc(160,0xd5)]))
packet.writeUInt32BE(0x7f000001,30) // destination is the loopback sensor
const rtp=Buffer.concat([header,frame(2,packet)])
const audio=pcm(1,2,(_time,side)=>side ? 203 : -203)
const missing=Buffer.from('error: cannot open file (test fixture)')
const reply=(id:number,cmd:string)=>{
  if(cmd==='listcalls {"zip":"no"}') {
    const answered=id===41 && connected
    return Buffer.from(JSON.stringify([fields,[{total:1}],
      ['12345',1797764400,'1001','1002',9,answered?5:0,answered?200:180,'lab-'+id]]))
  }
  media.push(id+' '+cmd.split(' ')[0])
  if(cmd==='getfile '+folder+'AUDIO/lab.wav')return id===41 && ready ? audio : missing
  if(cmd==='getfile '+folder+'RTP/lab.pcap')return id===41 ? rtp : missing
  if(cmd==='getfile '+folder+'SIP/lab.pcap')return id===41 ? sip(id) : missing
  if(id===42 && cmd.startsWith('file_exists '+folder+'RTP/'))return Buffer.from('not_exists')
  if(id===42 && cmd.startsWith('file_exists '+folder+'SIP/'))return Buffer.from('ok\n'+archive+':512')
  if(id===42 && cmd.startsWith('getfile_in_tar '+archive+' lab.pcap '))return sip(id)
  if(id===42 && cmd.startsWith('getfile_in_tar_check_complete '+archive+' lab.pcap '))return Buffer.from('OK')
  throw Error('Unexpected Manager request: '+cmd.split(' ')[0])
}
async function manager(id:number,port:number) {
  const host='127.0.0.1'
  const instance=createServer(socket=>{
    let buf=Buffer.alloc(0)
    socket.setTimeout(5000,()=>socket.destroy())
    socket.on('data',part=>{
      assert.ok(Buffer.isBuffer(part))
      buf=Buffer.concat([buf,part])
      if(buf.subarray(-4).toString()!==':sea')return
      assert.equal(buf.subarray(0,12).toString(),'aes-128-cbc:')
      const dec=createDecipheriv('aes-128-cbc',key,iv)
      const cmd=Buffer.concat([dec.update(buf.subarray(12,-4)),dec.final()]).toString()
      const enc=createCipheriv('aes-128-cbc',key,iv)
      socket.end(Buffer.concat([Buffer.from('aes:'),enc.update(reply(id,cmd)),enc.final()]))
    })
  })
  managers.push(instance)
  instance.listen(port,host)
  await once(instance,'listening')
}
try {
  await manager(41,60109)
  await manager(42,60110)
  server=spawn(process.execPath,['server/index.mjs'],{stdio:['ignore','pipe','inherit'],
    env:{...db,NODE_ENV:'production',NITRO_HOST:'127.0.0.1',NITRO_PORT:'0',VOIPUI_AUTH_SOURCE:'voipmonitor',
      CREDENTIALS_DIRECTORY:temp,
      VOIPUI_SMTP_FILE:join(temp,'missing.json'),TMPDIR:temp}})
  const log=createInterface({input:server.stdout!})
  const [line]=await once(log,'line',{signal:AbortSignal.timeout(15000)})
  const site=/^Listening on (http:\/\/127\.0\.0\.1:\d+)\/?$/.exec(line)?.[1]
  assert.ok(site)
  let cookie=''
  async function request(route:string,status=200,body?:object) {
    const res=await fetch(site+'/api/'+route,{method:body?'POST':'GET',headers:{origin:site!,cookie,'content-type':'application/json'},
      body:body ? JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)})
    assert.equal(res.status,status,route+' HTTP '+res.status+', expected '+status)
    if(status!==200)await res.body?.cancel()
    return res
  }
  async function login(name:string) {
    cookie=''
    const res=await request('auth',200,{action:'login',name,password})
    cookie=res.headers.get('set-cookie')!.split(';')[0]!
    await res.body?.cancel()
    const auth=await (await request('auth')).json()
    assert.equal(auth.identity.provider,'voipmonitor')
  }
  async function live(sensors:number[]) {
    const Socket=WebSocket as unknown as new(url:string,options:{headers:Record<string,string>})=>WebSocket
    const ws=new Socket(site!.replace('http:','ws:')+'/api/live',{headers:{Origin:site!,Cookie:cookie}})
    try {
      await new Promise<void>((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('Live Calls timeout')),9000)
        const done=()=>{clearTimeout(timeout);resolve()}
        ws.onopen=()=>ws.send('subscribe calls.active')
        ws.onclose=e=>!sensors.length && e.code===4001 ? done() : reject(Error('Unexpected close '+e.code))
        ws.onerror=()=>reject(Error('Live Calls transport error'))
        ws.onmessage=e=>{
          try {
            if(e.data==='ping'){ws.send('pong');return}
            const msg=JSON.parse(String(e.data))
            assert.equal(msg.channel,'calls.active')
            if(msg.type==='snapshot'){
              assert.deepEqual(msg.rows.map((r:{sensorId:number})=>r.sensorId).sort(),sensors)
              assert.deepEqual(msg.status.sensors.map((r:{id:number})=>r.id).sort(),sensors)
              assert.ok(sensors.length)
              if(sensors.length===1)return done()
              assert.ok(msg.rows.every((r:{connected:boolean})=>!r.connected))
              connected=true
            } else {
              assert.equal(msg.type,'delta')
              assert.equal(msg.rows.length,1)
              assert.equal(msg.rows[0].sensorId,41)
              assert.equal(msg.rows[0].connected,true)
              done()
            }
          } catch(error){clearTimeout(timeout);reject(error)}
        }
      })
    } finally {ws.close()}
  }
  const path=(id:number,kind:string)=>'calls/'+id+'/'+kind+'?date='+encodeURIComponent(time)
  async function bytes(route:string,type:string) {
    const res=await request(route)
    assert.equal(res.headers.get('content-type'),type)
    return {data:Buffer.from(await res.arrayBuffer()),headers:res.headers}
  }
  async function checkReport(calls:number) {
    const journal=await (await request('calls?'+new URLSearchParams(report))).json()
    assert.deepEqual(journal.rows.map((r:{ID:string})=>r.ID).sort(),calls===2?['101','102']:['101'])
    const result=await (await request('reports',200,report)).json()
    assert.equal(result.total.calls,journal.rows.length)
    assert.equal(result.total.calls,calls)
    assert.equal(result.total.answered,1)
    assert.equal(result.total.asr,100/calls)
    assert.equal(result.total.acd,26)
  }
  await login('mgr')
  await live([41,42])
  console.log('PASS Live Calls snapshot and answer delta')
  const full=await bytes(path(101,'pcap'),'application/vnd.tcpdump.pcap')
  assert.deepEqual(full.data,Buffer.concat([sip(41),rtp.subarray(header.length)]))
  assert.equal(full.headers.get('x-cdr-missing'),null)
  const flow=await (await request(path(101,'sip'))).json()
  assert.equal(flow.messages.length,1)
  assert.match(JSON.stringify(flow.messages),/INVITE/)
  const partial=await bytes(path(102,'pcap'),'application/vnd.tcpdump.pcap')
  assert.deepEqual(partial.data,sip(42))
  assert.equal(partial.headers.get('x-cdr-missing'),'RTP')
  assert.ok(media.includes('42 getfile_in_tar_check_complete'))
  console.log('PASS separate Manager routing, merged PCAP, SIP from TAR and missing RTP')
  for(const download of [false,true]) {
    const wav=await bytes(path(101,'audio')+(download?'&download=1':''),'audio/wav')
    assert.deepEqual(wav.data,audio)
    assert.equal(wav.headers.get('content-disposition')?.split(';')[0],download?'attachment':'inline')
  }
  ready=false
  const decoded=await bytes(path(101,'audio'),'audio/wav')
  assert.equal(decoded.data.toString('ascii',0,4),'RIFF')
  assert.equal(decoded.data.toString('ascii',8,12),'WAVE')
  assert.equal(decoded.data.length,44+320*4)
  assert.ok(decoded.data.subarray(44).some(b=>b!==0))
  await request(path(102,'audio'),404)
  await checkReport(2)
  const audit=await (await request('native-audit')).json()
  for(const activity of [91,1,2,3])assert.ok(audit.rows.some((row:{activity:number})=>row.activity===activity))
  const event=audit.rows.find((row:{activity:number})=>row.activity===1)
  const linked=await (await request('native-audit-calls?id='+event.id)).json()
  assert.deepEqual(linked.rows.map((r:{ID:string})=>r.ID),['101'])
  console.log('PASS prepared and reconstructed WAV, download, missing recording, manual report and audit link')
  await login('limited')
  await live([41])
  await checkReport(1)
  const restricted=await bytes(path(101,'pcap'),'application/vnd.tcpdump.pcap')
  assert.deepEqual(restricted.data,sip(41))
  const playback=await bytes(path(101,'audio'),'audio/wav')
  assert.deepEqual(playback.data,decoded.data)
  const before=media.length
  await request(path(101,'pcap').replace('11%3A00','11%3A01'),404)
  await request(path(102,'pcap'),404)
  await request(path(102,'sip'),404)
  await request(path(102,'audio'),404)
  await request(path(101,'audio')+'&download=1',403)
  await login('denied')
  await live([])
  await request(path(101,'pcap'),403)
  await request(path(101,'audio'),403)
  await request('reports',403,report)
  assert.equal(media.length,before)
  const logout=await request('auth',200,{action:'logout'})
  await logout.body?.cancel()
  // Replay the old cookie, not an anonymous request.
  await request(path(101,'pcap'),401)
  assert.equal(media.length,before)
  console.log('PASS sensor scope across WebSocket, PCAP, audio and report, no_rtp and denials')
} finally {
  if(server?.pid && server.exitCode===null && !server.signalCode) {
    const exit=once(server,'exit')
    server.kill()
    const timer=setTimeout(()=>server?.kill('SIGKILL'),3000)
    await exit
    clearTimeout(timer)
  }
  for(const manager of managers)manager.close()
  rmSync(temp,{recursive:true,force:true})
}
