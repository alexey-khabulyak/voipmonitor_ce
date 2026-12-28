import assert from 'node:assert/strict'
import test from 'node:test'
import { endpointVisibility } from '../server/utils/visibility.ts'
import type { Visibility } from '../shared/visibility.ts'
import { captureOptions } from '../shared/sniffer.ts'
import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, type CompiledQuery } from 'kysely'
import { livepacketTable, prepareSlot, snifferSlots, snifferUids } from '../server/utils/sniffer-slots.ts'
import { runSniffer, sniffPacket, type SnifferSlot } from '../server/utils/sniffer-feed.ts'
import { SnifferPcap } from '../server/utils/sniffer-pcap.ts'

const header = Buffer.from('d4c3b2a1020004000000000000000000ffff000001000000', 'hex')
function packet(text: string, us: number, reverse = false, tcp = false) {
  const payload = Buffer.from(text)
  const data = Buffer.alloc(16 + 18 + 20 + (tcp ? 20 : 8) + payload.length)
  data.writeUInt32LE(1800000000)
  data.writeUInt32LE(us, 4)
  data.writeUInt32LE(data.length - 16, 8)
  data.writeUInt32LE(data.length - 16, 12)
  data.writeUInt16BE(0x8100, 28)
  data.writeUInt16BE(0x0800, 32)
  data[34] = 0x45
  data.writeUInt16BE(data.length - 34, 36)
  data[43] = tcp ? 6 : 17
  data.set(reverse ? [192,0,2,2,192,0,2,1] : [192,0,2,1,192,0,2,2], 46)
  data.writeUInt16BE(reverse ? 5080 : 5060, 54)
  data.writeUInt16BE(reverse ? 5060 : 5080, 56)
  if (tcp) data[66] = 0x50
  else data.writeUInt16BE(data.length - 54, 58)
  payload.copy(data, data.length - payload.length)
  return data
}

const options = captureOptions.parse({sensor:1,ip:'192.0.2.1',port:5060,number:'',type:'MESSAGE',seconds:15})
const msg = 'MESSAGE sip:200@example.org SIP/2.0\r\nAuthorization: Digest private\r\nCall-ID: lab\r\nCSeq: 11 MESSAGE\r\nContent-Length: 6\r\n\r\nsecret'
const data = Buffer.concat([Buffer.from('#'),header,packet(msg,124),Buffer.from('#')])

test('sniffer requires a bounded sensor filter and rejects injected arguments',()=>{
  for (const change of [{sensor:0},{seconds:0},{ip:'0.0.0.0'},{ip:'192.0.2.1/8'},{number:'1\n'},{port:0},
    {number:'1'.repeat(16)},{uid:1},{ip:'',type:''},{type:'UNKNOWN'}])
    assert.equal(captureOptions.safeParse({...options,...change}).success,false)
})
test('sniffer reads framed PCAP, preserves SIP and rejects stale or mismatched traffic',()=>{
  const rows = sniffPacket(data,0,options)
  assert.ok(rows[0] && !rows[0].masked)
  assert.equal(rows[0].callId,'lab')
  assert.equal(rows[0]?.method,'MESSAGE')
  assert.equal(rows[0].headers+'\r\n\r\n'+rows[0].body,msg)
  assert.deepEqual(sniffPacket(data,1800000000000125,options),[])
  assert.deepEqual(sniffPacket(data,0,{...options,port:5090}),[])
  assert.deepEqual(sniffPacket(data,0,{...options,ip:'192.0.2.5'}),[])
  assert.deepEqual(sniffPacket(data.subarray(1),0,options),[])
})
test('PCAP combines original frames once in timestamp order and preserves duplicates and unparsed SIP',()=>{
  const archive=new SnifferPcap()
  const wrap=(record:Buffer)=>Buffer.concat([Buffer.from('#'),header,record,Buffer.from('#')])
  const first=packet(msg+msg,42,false,true)
  const badSip=packet('incomplete',110)
  assert.equal(sniffPacket(data,0,options,archive).length,1)
  assert.equal(sniffPacket(wrap(first),0,options,archive).length,2)
  assert.equal(sniffPacket(wrap(badSip),0,options,archive).length,0)
  sniffPacket(data,0,options,archive)
  assert.equal(archive.count,4)
  const original=packet(msg,124)
  assert.deepEqual(archive.file(),Buffer.concat([header,first,badSip,original,original]))
  archive.release()
  sniffPacket(data,0,options,archive)
  assert.equal(archive.file(),undefined)
})
test('PCAP excludes malformed, stale, and non-matching frames without leaking to another session',()=>{
  const own=new SnifferPcap(), other=new SnifferPcap()
  sniffPacket(data,0,options,own)
  sniffPacket(data,1800000000000125,options,other)
  sniffPacket(data,0,{...options,ip:'192.0.2.3'},other)
  sniffPacket(data,0,{...options,port:9999},other)
  for(const offset of [0,1,5,21,33,data.length-1]){
    const malformed=Buffer.from(data)
    malformed[offset]^=255
    sniffPacket(malformed,0,options,other)
  }
  assert.equal(other.count,0)
  assert.deepEqual(own.file(),data.subarray(1,-1))
})
const group:Visibility = {sensors:'1',ips:'192.0.2.0/24',numbers:'1001',combine:'all',proxy:true}
const personal:Visibility = {...group,ips:'',numbers:'20%'}
const policy=endpointVisibility([group,personal])
const sip=msg.replace('Call-ID:', 'From: <sip:1001@test>;tag=abc\r\nTo: sip:200@test\r\nCall-ID:')
const reply=sip.replace('MESSAGE sip:200@example.org SIP/2.0','SIP/2.0 200 OK')
const wrap=(text:string,reverse=false,tcp=false)=>Buffer.concat([Buffer.from('#'),header,packet(text,124,reverse,tcp),Buffer.from('#')])

test('scoped sniffer verifies both parties and the entire frame before retaining PCAP',()=>{
  const pcap=new SnifferPcap()
  const read=(bytes:Buffer,filters=options,access=policy)=>sniffPacket(bytes,0,filters,pcap,access)
  const other=sip.replace('1001','10010')
  const mixed=wrap(sip+other,false,true)
  const missing=sip.replace('sip:200@test','sip:test')
  for (const invalid of [data,wrap(other),wrap(missing),wrap(reply.replace('1001','3000'),true),mixed,
    wrap(sip+other),wrap(sip+'incomplete',false,true),wrap(sip.replace('To:','To: sip:999@test\r\nt:')),
    wrap(sip.replace('200@test','200@test,sip:999@test')),wrap(sip.replace('11 MESSAGE','11 INVITE')),
    wrap(sip.replace('Length: 6','Length: 90')),wrap(sip.replace('From:', ' From:'))])
    assert.deepEqual(read(invalid),[])
  const valid=wrap(sip)
  assert.deepEqual(read(valid,{...options,sensor:2}),[])
  assert.deepEqual(read(valid,{...options,number:'999'}),[])
  assert.deepEqual(read(valid,{...options,type:'OPTIONS'}),[])
  assert.deepEqual(read(valid,options,endpointVisibility([{...group,ips:'198.51.100.0/24'}])),[])
  const headers=[{level:0,key:'custom_header_1_1',pattern:'red'}]
  for (const extra of [{domains:'test'}, {vlans:[0]}, {cdrHeaders:headers}, {messageHeaders:headers}]) {
    const restricted=endpointVisibility([{...group,...extra,combine:'any'}])
    assert.deepEqual(read(valid,options,restricted),[])
  }
  assert.equal(pcap.count,0)
  assert.equal(pcap.file(),undefined)
  const response=wrap(reply,true), tcp=wrap(sip+sip,false,true)
  assert.equal(read(valid,{...options,number:'001'}).length,1)
  assert.equal(read(response)[0]!.code,200)
  assert.equal(read(tcp).length,2)
  assert.equal(pcap.count,3)
  assert.deepEqual(pcap.file(),Buffer.concat([header,...[valid,response,tcp].map(b=>b.subarray(25,-1))]))
  assert.equal(read(wrap(missing),options,endpointVisibility([{...group,numbers:'4444',combine:'any'}])).length,1)
  const countOnly=new SnifferPcap(false)
  assert.equal(sniffPacket(valid,0,options,countOnly,policy).length,1)
  assert.equal(countOnly.count,1)
  assert.equal(countOnly.file(),undefined)
  countOnly.release()
  assert.equal(countOnly.count,0)
})

test('masked sniffer projects both parties and technical fields only, including responses and TCP',()=>{
  const access=endpointVisibility([{...group,numberMask:'last4'},{...personal,numberMask:'last2'}])
  const archive=new SnifferPcap()
  const read=(bytes:Buffer)=>sniffPacket(bytes,0,options,archive,access)
  const request=sip.replace('200@test','200456@test').replace('lab','secret-1001').replace('11 MESSAGE','123456 MESSAGE')
  const response=request.replace('MESSAGE sip:200@example.org SIP/2.0','SIP/2.0 403 private-1001')
  for(const invalid of [data,wrap(request+request.replace('1001@test','1002@test'),false,true),
    wrap(request+'broken',false,true),wrap(request.replace('To:', 'To: sip:200@test\r\nTo:'))])
    assert.deepEqual(read(invalid),[])
  assert.deepEqual(sniffPacket(wrap(request),0,{...options,number:'1001'},archive,access),[])
  assert.equal(archive.count,0)
  const pair=read(wrap(request+response,false,true))
  assert.equal(pair.length,2)
  assert.equal(archive.count,1)
  assert.equal(archive.file(),undefined)
  const rows=[...pair,...read(wrap(response,true))]
  assert.equal(rows[2]!.from,'192.0.2.2:5080')
  assert.deepEqual(rows.map(r=>r.code),[null,403,403])
  for(const row of rows){
    assert.ok(row.masked)
    assert.deepEqual(Object.keys(row).sort(),['called','caller','captureSource','code','from','masked','method','time','to','transport'])
    assert.deepEqual([row.caller,row.called,row.method],['****01','****56','MESSAGE'])
  }
  assert.doesNotMatch(JSON.stringify(rows),/private|1001|200456|123456|secret|test|example/)
  const unknown=wrap(request.replaceAll('MESSAGE','X1001'))
  const [item]=sniffPacket(unknown,0,{...options,type:''},archive,endpointVisibility([{...group,numberMask:'hidden'}]))
  assert.ok(item?.masked)
  assert.deepEqual([item.method,item.caller,item.called],['','****','****'])
  assert.equal(archive.file(),undefined)
})

test('masked number probes are denied before reserving a Manager slot',async()=>{
  const {io,owned}=manager()
  const access=endpointVisibility([{...group,numberMask:'hidden'}])
  const denied=await runSniffer({...io,policy:access,status:async()=>assert.fail()},
    {...options,number:'001'},new AbortController().signal,()=>assert.fail())
  assert.equal(denied,'denied')
  assert.equal(owned.size,0)
})

test('forbidden sensors never reach Manager and hidden rows emit no counters or notifications',async()=>{
  const {io,owned,stopped}=manager()
  const ctrl=new AbortController()
  let reads=0
  const scoped={...io,policy,read:async()=>{
    reads++
    if(reads===1)return [{id:'1',data:wrap(sip.replace('1001','9001'))}]
    return [{id:'2',data:wrap(sip)},{id:'3',data}]
  }}
  assert.equal(await runSniffer({...scoped,status:async()=>assert.fail()},{...options,sensor:2},ctrl.signal,()=>assert.fail()),'denied')
  const result=await runSniffer(scoped,options,ctrl.signal,frame=>{
    if(frame.state==='data'){
      assert.equal(reads,2)
      assert.equal(frame.skipped,0)
      assert.equal(frame.rows.length,1)
      assert.doesNotMatch(JSON.stringify(frame),/9001/)
      assert.match(JSON.stringify(frame),/Digest private/)
      ctrl.abort()
    }
  },1)
  assert.equal(result,'stopped')
  assert.equal(owned.size,0)
  assert.deepEqual(stopped,[910041])
})

function manager(){
  const owned = new Map<SnifferSlot,string>()
  const stopped:SnifferSlot[] = []
  const io = {
    slots:[910041,910042],
    status:async (slot:SnifferSlot)=>owned.get(slot) ?? '0',
    cursor:async()=>({id:'0',since:0}),
    start:async(slot:SnifferSlot,params:Record<string,string|number>)=>{
      assert.equal(params.timeout,15)
      assert.equal(params.filter_sip_type,'M')
      owned.set(slot,'1 '+JSON.stringify(params))
    },
    stop:async(slot:SnifferSlot)=>{ stopped.push(slot); owned.delete(slot) },
    read:async()=>[{id:'1',data}]
  }
  return {io,owned,stopped}
}
test('concurrent sessions reserve separate slots and disconnect stops only the owner',async()=>{
  const {io,owned,stopped}=manager()
  const a=new AbortController(), b=new AbortController()
  const ready=Promise.withResolvers<void>()
  const first=runSniffer(io,options,a.signal,f=>{if(f.state==='data')ready.resolve()})
  await ready.promise
  const second=await runSniffer(io,options,b.signal,f=>{if(f.state==='running')b.abort()})
  assert.equal(second,'stopped')
  assert.deepEqual(stopped,[910042])
  assert.equal(owned.size,1)
  a.abort()
  assert.equal(await first,'stopped')
  assert.equal(owned.size,0)
})
test('only explicit positive integer slots in Manager range can be used',()=>{
  assert.deepEqual(snifferUids('73, 83'),[73,83])
  assert.deepEqual(snifferUids('2,2'),[2])
  for(const s of ['',undefined,'0','001','1,,2','1,2,3','3,','1.1','-2','1e2','2147483648','1;delete'])
    assert.deepEqual(snifferUids(s),[])
})

test('missing slots never contact Manager, custom UIDs only use the selected table',async()=>{
  const {io,stopped}=manager()
  const controller=new AbortController()
  assert.equal(await runSniffer({...io,slots:[],status:async()=>assert.fail()},options,controller.signal,()=>assert.fail()),'unavailable')
  const reason=await runSniffer({...io,slots:[73]},options,controller.signal,f=>{if(f.state==='running')controller.abort()})
  assert.equal(reason,'stopped')
  assert.deepEqual(stopped,[73])
})

test('foreign captures stay untouched and a failed SQL read stops the local filter',async()=>{
  const {io,owned,stopped}=manager()
  owned.set(910041,'1 {"vmui":"other"}')
  owned.set(910042,'1 {}')
  const run=()=>runSniffer(io,options,new AbortController().signal,()=>{})
  assert.equal(await run(),'busy')
  owned.delete(910042)
  io.read=async()=>{throw new Error('test')}
  assert.equal(await run(),'error')
  assert.deepEqual(stopped,[910042])
  assert.equal(owned.size,1)
})
test('lost start acknowledgement still triggers ownership check and cleanup',async()=>{
  const {io,stopped}=manager()
  const start=io.start
  io.start=async(uid,params)=>{await start(uid,params);throw new Error('timeout')}
  assert.equal(await runSniffer(io,options,new AbortController().signal,()=>{}),'error')
  assert.deepEqual(stopped,[910041])
})

test('a free slot is prepared before use, an unusable one is skipped and never reaches the sensor',async()=>{
  const {io,owned,stopped}=manager()
  const order:string[]=[]
  const prepared=(ready:SnifferSlot[])=>({...io,
    prepare:async(slot:SnifferSlot)=>{ order.push('prepare '+slot); return ready.includes(slot) },
    cursor:async()=>{ order.push('cursor'); return {id:'0',since:0} }})
  const run=(ready:SnifferSlot[])=>{
    const controller=new AbortController()
    return runSniffer(prepared(ready),options,controller.signal,f=>{if(f.state==='running')controller.abort()})
  }
  assert.equal(await run([910042]),'stopped')
  assert.deepEqual(order,['prepare 910041','prepare 910042','cursor'])
  assert.deepEqual(stopped,[910042])
  const start=io.start
  io.start=async()=>assert.fail()
  assert.equal(await run([]),'unavailable')
  // A slot taken by another GUI is left alone. Waiting can help, so the answer is busy.
  owned.set(910041,'1 {"vmui":"other"}')
  order.length=0
  assert.equal(await run([]),'busy')
  assert.deepEqual(order,['prepare 910042'])
  io.start=start
  assert.equal(await run([910042]),'stopped')
  assert.equal(owned.size,1)
})

function schema(tables:Record<string,number>, ip='int unsigned'){
  const state={tables,ip,deny:[] as string[],log:[] as string[]}
  class Driver extends DummyDriver {
    async acquireConnection(){
      return {
        async executeQuery({sql,parameters}:CompiledQuery){
          const text=sql.replace(/\s+/g,' ').trim()
          if(text.includes("table_name='cdr'")) return {rows:state.ip ? [{type:state.ip},{type:state.ip}] : []} as never
          if(text.startsWith('select'))
            return {rows:parameters.filter(name=>String(name) in state.tables)
              .map(name=>({name,readable:String(state.tables[String(name)])}))} as never
          const [,verb,name]=/^(create table if not exists|truncate table) `(livepacket_\d+)`/.exec(text)!
          const action=verb==='truncate table' ? 'truncate' : 'create'
          state.log.push(action+' '+name)
          if(state.deny.includes(action)) throw Object.assign(new Error('denied'),{errno:1142})
          if(action==='create') state.tables[name!]??=3
          return {rows:[]} as never
        },
        async *streamQuery(){}
      }
    }
  }
  const db=new Kysely<object>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new Driver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  return {db,state}
}

test('reserved UIDs without a table count as slots, a table without the reader columns does not',async()=>{
  const {db}=schema({livepacket_910042:2})
  assert.deepEqual(await snifferSlots(db,'910041,910042'),[910041])
  assert.deepEqual(await snifferSlots(db,'910041,0'),[])
  assert.deepEqual(await snifferSlots(db,''),[])
  assert.deepEqual(await snifferSlots(schema({livepacket_7:3,livepacket_8:3}).db,'7, 8'),[7,8])
})

test('a missing livepacket table is created as the original GUI defines it and cleared before each capture',async()=>{
  const {db,state}=schema({})
  assert.equal(await prepareSlot(db,910041),true)
  assert.deepEqual(state.log,['create livepacket_910041','truncate livepacket_910041'])
  assert.equal(await prepareSlot(db,910041),true)
  assert.deepEqual(state.log.slice(2),['truncate livepacket_910041'])
  const ddl=livepacketTable(1).compile(db).sql.replace(/\s+/g,' ')
  for(const part of ['create table if not exists `livepacket_1` (','id int unsigned not null auto_increment,',
    'id_sensor int unsigned default null,','sipcallerip int unsigned not null,','sipcalledip int unsigned not null,',
    'created_at timestamp not null default current_timestamp on update current_timestamp,',
    'data varbinary(10000) not null,','vlan smallint unsigned default null,','key created_at (created_at, microseconds)',
    'engine=InnoDB default charset=latin1 row_format=compressed'])
    assert.ok(ddl.includes(part),part)
})

test('unconfirmed schemas, denied DDL and foreign tables leave the slot unused without touching it',async()=>{
  for(const ip of ['varbinary(16)','int','']) {
    const {db,state}=schema({},ip)
    assert.equal(await prepareSlot(db,910041),false)
    assert.deepEqual(state.log,[])
  }
  assert.equal((await prepareSlot(schema({},'int(10) unsigned').db,5)),true)
  const denied=schema({})
  denied.state.deny=['create']
  assert.equal(await prepareSlot(denied.db,910041),false)
  assert.deepEqual(denied.state.log,['create livepacket_910041'])
  const foreign=schema({livepacket_910041:1})
  assert.equal(await prepareSlot(foreign.db,910041),false)
  assert.deepEqual(foreign.state.log,[])
  // Tables provided by an administrator keep working with a read-only account.
  const reader=schema({livepacket_910041:3},'varbinary(16)')
  reader.state.deny=['truncate']
  assert.equal(await prepareSlot(reader.db,910041),true)
  assert.deepEqual(reader.state.log,['truncate livepacket_910041'])
  const broken=schema({})
  broken.db.getExecutor=()=>{throw new Error('offline')}
  await assert.rejects(prepareSlot(broken.db,910041))
})
