import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import { allowedMessageFilters, messageFilters, messageKey, messageSql, messageStem, publicMessage, storedMessage, type StoredMessage } from '../server/utils/message-query.ts'
import { historyDigest } from '../server/utils/journal-feed.ts'
import { createMessageFeed, messageRevisionSql } from '../server/utils/message-feed.ts'
import { needsHistoryRefresh, type MessagePage } from '../shared/messages.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { messageHeaders, messageHeaderFragment, readMessageHeader } from '../shared/messageHeaders.ts'

const db = new Kysely({ dialect:{
    createAdapter: () => new MysqlAdapter(), createDriver: () => new DummyDriver(),
    createIntrospector: db => new MysqlIntrospector(db), createQueryCompiler: () => new MysqlQueryCompiler(),
  } })
const date='2026-12-17 21:00:00'
test('native journals isolate data, totals, method filters and WebSocket revisions',()=>{
  const q=messageFilters.parse({})
  assert.equal(allowedMessageFilters(q,'none'),null)
  assert.equal(allowedMessageFilters({...q,method:'NOTIFY'},'messages'),null)
  assert.equal(allowedMessageFilters({...q,method:'MESSAGE'},'transactions'),null)
  assert.ok(!messageFilters.safeParse({transactionsOnly:true}).success)
  for(const scope of ['transactions','messages'] as const){
    const query=messageSql(allowedMessageFilters(q,scope)!,0)
    for(const stmt of [query.rows,query.count,messageRevisionSql([],0,scope)]){
      const sql=stmt.compile(db).sql
      assert.match(sql,scope==='transactions'?/from sip_msg/:/from message/)
      assert.doesNotMatch(sql,scope==='transactions'?/from message/:/from sip_msg/)
    }
  }
})

test('message history keeps method and time in each key, binds filters and excludes bodies',()=>{
  const filters=messageFilters.parse({page:2,ip:'192.0.2.1',sensorId:'1',number:"demo'%_",code:'200',
    from:'2026-12-17T20:00:00Z',to:'2026-12-17T21:00:00Z'})
  const result=messageSql(filters,Date.now())
  const rows=result.rows.compile(db)
  const count=result.count.compile(db)
  for(const query of [rows,count]){
    assert.ok(!query.sql.includes("demo'%_"))
    assert.equal(query.parameters.filter(p=>p==="demo'%_").length,4)
    assert.equal(query.sql.match(/locate\(convert\(\? using utf8mb4\), convert\(\w+ using utf8mb4\) collate utf8mb4_unicode_ci\)>0/g)?.length,4)
    assert.match(query.sql,/calldate>=\? and calldate<\?/)
    assert.match(query.sql,/time>=\? and time<\?/)
    assert.match(query.sql,/union all/)
    assert.doesNotMatch(query.sql,/request_content\b|response_content\b|message\.message|select \* from message/)
  }
  assert.deepEqual(rows.parameters.slice(-2),[25,25])
  const key=messageKey.parse({method:'OPTIONS',time:date,id:'18446744073709551615'})
  const detail=storedMessage(key).compile(db)
  assert.match(detail.sql,/cast\(callid as binary\) as referenceBytes/)
  assert.match(rows.sql,/cast\(fbasename as binary\) as referenceBytes/)
  assert.deepEqual(detail.parameters,[key.id,date,8])
  assert.doesNotMatch(detail.sql,/from message\b/)
  assert.match(messageSql({...filters,method:'MESSAGE',code:'none'},0).rows.compile(db).sql,/lastSIPresponseNum is null/)
  assert.equal(messageKey.safeParse({...key,id:'18446744073709551616'}).success,false)
  for (const q of [{method:'REGISTER'},{ip:'0.0.0'},{code:'701'},{from:'2026-12-17T20:00:00Z'},{page:0},{number:'a\nb'}])
    assert.equal(messageFilters.safeParse(q).success,false)
})
test('SIP capture keys keep fractional SQL time without changing journal filter precision',()=>{
  for (const method of ['MESSAGE','OPTIONS','SUBSCRIBE','NOTIFY']) {
    for (const suffix of ['', '.000', '.125', '.123456']) {
      const time=date+suffix
      const key=messageKey.parse({method,time,id:'4'})
      assert.deepEqual(storedMessage(key).compile(db).parameters.slice(0,2),['4',time])
    }
    for (const time of [date+'.',date+'.1234567',date+'.123Z','2026-02-29 12:45:00.001'])
      assert.equal(messageKey.safeParse({method,time,id:'4'}).success,false)
  }
})
test('SIP message header links and queries accept only the fixed parsed fields with bounded rules',()=>{
  const text='+AbC:тест%#_?&'
  for (const {name} of messageHeaders) {
    const headerRule=name+':'+text
    const parsed=messageFilters.parse({headerRule})
    assert.equal(parsed.headerRule?.name,name)
    assert.equal(parsed.headerRule?.pattern,text)
    assert.deepEqual(readMessageHeader(messageHeaderFragment(headerRule)),parsed.headerRule)
  }
  for(const headerRule of ['Authorization:%','request_content:%','fbasename:%','Call-ID:', 'CSeq:R(.*.*)',
    'From.user:'+Array(13).fill('1').join(','),'To.domain:bad\nname','Call-ID:'+'a'.repeat(256)]) {
    assert.equal(messageFilters.safeParse({headerRule}).success,false)
    assert.equal(readMessageHeader(messageHeaderFragment(headerRule)),undefined)
  }
  assert.equal(readMessageHeader('#header=Call-ID:%ZZ'),undefined)
  const query={headerRule:'Call-ID:abc%'}
  assert.deepEqual(apiRights('/api/messages','GET',query,true),['messages','directories'])
  assert.equal(apiRights('/api/messages','GET',query,true,true),null)
  assert.deepEqual(apiRights('/api/messages','GET',{},true),['messages'])
})

test('SIP header conditions are bound to count and rows and never match a MESSAGE file name',()=>{
  const check=(headerRule:string)=>messageSql(messageFilters.parse({headerRule}),0)
  const calls=check("call-id:A'B%,!C_")
  for(const q of [calls.count,calls.rows]){
    const query=q.compile(db)
    assert.ok(query.parameters.includes("A'B%") && query.parameters.includes('C=_'))
    assert.ok(!query.sql.includes("A'B"))
    assert.match(query.sql,/from message where .*0=1/)
    assert.match(query.sql,/cast\(callid as char\) collate utf8mb4_bin like/)
    assert.doesNotMatch(query.sql,/cast\(fbasename as char/)
  }
  const seq=check('CSeq:0').count.compile(db)
  assert.match(seq.sql,/cseq is not null/)
  assert.match(seq.sql,/0=1/)
  assert.match(check('To.domain:R(^test)').rows.compile(db).sql,/cast\(domain_dst as char\) regexp \?/)
})

test('capture names are server-derived and storage internals remain private',()=>{
  const row={method:'OPTIONS',pcapStored:'1',sensorId:1,reference:'lab/+@demo',cseq:0,micros:'1797541670974057'} as StoredMessage
  assert.equal(messageStem(row),'OPT_lab__@demo_0_1797541670974057')
  assert.equal(messageStem({...row,method:'MESSAGE'}),'lab__@demo')
  assert.equal(messageStem({...row,method:'MESSAGE',reference:'..'}),undefined)
  assert.equal(messageStem({...row,method:'MESSAGE',reference:'a'.repeat(256)}),undefined)
  assert.equal(messageStem({...row,method:'MESSAGE',reference:'a@b'}),'a@b')
  assert.equal(messageStem({...row,spool:2}),undefined)
  assert.equal(messageStem({...row,pcapStored:0}),undefined)
  const latin={...row,reference:'café',referenceBytes:Buffer.from('café','latin1')}
  assert.equal(messageStem(latin),'OPT_caf__0_1797541670974057')
  assert.equal(messageStem({...latin,method:'MESSAGE'}),'caf_')
  assert.equal(messageStem({...latin,method:'MESSAGE',referenceBytes:Buffer.from('café')}),'caf__')
  for(const mask of [undefined,'hidden'] as const) assert.ok(!('referenceBytes' in publicMessage(latin,mask)))
  const item=publicMessage(row)
  assert.ok(item.capture && !('micros' in item) && !('spool' in item))
})
test('masked SIP history retains technical metadata only for text and transaction rows',()=>{
  const row:StoredMessage={id:'5',time:date,method:'MESSAGE',sensorId:1,source:'192.0.2.1',destination:'192.0.2.2',
    sport:5060,dport:5070,caller:'+12345678',called:'1001',callerDomain:'private-a',calledDomain:'private-b',
    reference:'private@lab',referenceBytes:Buffer.from('private@lab'),code:200,cseq:7,latency:9,repeats:1,bytes:40,spool:0,pcapStored:1,micros:'1797541670974057'}
  for(const method of ['MESSAGE','OPTIONS','SUBSCRIBE','NOTIFY'] as const){
    const original={...row,method}
    const item=publicMessage(original,'last4')
    assert.deepEqual([item.method,item.caller,item.called,item.code,item.bytes],[method,'****5678','****01',200,40])
    assert.equal(item.capture,false)
    assert.doesNotMatch(JSON.stringify(item),/private|12345678|1001|pcapStored|micros|spool/)
    assert.equal(publicMessage(original,'last2').caller,'****78')
    assert.equal(publicMessage(original,'hidden').called,'****')
    assert.ok(publicMessage(original).capture)
  }
  const empty=publicMessage({...row,caller:null,called:'sip:1001'},'last4')
  assert.equal(empty.caller,null)
  assert.equal(empty.called,'****')
  assert.deepEqual(apiRights('/api/messages','GET',{},true,true),['messages'])
  for (const format of ['headers','pcap'])
    assert.equal(apiRights('/api/messages/file','GET',{format},true,true),null)
  assert.deepEqual(apiRights('/api/messages/file','GET',{format:'headers'},true,false),['messages'])
})

test('late first history signal only repeats the fallback when the result may have changed',()=>{
  const page={revision:historyDigest('1/2')} as MessagePage
  const signal={channel:'messages.history' as const,available:true,revision:historyDigest('1/2')}
  assert.equal(needsHistoryRefresh(signal,page,false),false)
  assert.equal(needsHistoryRefresh(signal,page,true),true)
  assert.equal(needsHistoryRefresh({...signal,revision:historyDigest('1/3')},page,false),true)
  assert.equal(needsHistoryRefresh({...signal,available:false},page,true),false)
  assert.equal(needsHistoryRefresh(signal,undefined,false),true)
})
test('one history watcher broadcasts changes and recovery, stops with last subscriber',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let value='1/2', checks=0
  const feed=createMessageFeed(async()=>{checks++;if(!value)throw Error();return value},10)
  const a:string[]=[],b:string[]=[]
  const stop=feed(m=>a.push(m))
  await setImmediate()
  const end=feed(m=>b.push(m))
  assert.equal(checks,1)
  for (const next of ['1/2','1/3','','','1/3']){
    value=next
    t.mock.timers.tick(10)
    await setImmediate()
  }
  assert.deepEqual(a,b)
  assert.deepEqual(a.map(s=>JSON.parse(s).available),[true,true,false,true])
  assert.ok(!a.join('').includes('1/3'))
  assert.equal(JSON.parse(a[0]!).revision, historyDigest('1/2'))
  stop();end()
  t.mock.timers.tick(100)
  assert.equal(checks,6)
})
