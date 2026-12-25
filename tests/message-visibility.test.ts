import { installRegexp } from './sql-regexp.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect, type RawBuilder } from 'kysely'
import type { Visibility } from '../shared/visibility.ts'
import { messageMethods } from '../shared/messages.ts'
import { visibleSensors } from '../server/utils/visibility.ts'
import { historyDigest } from '../server/utils/journal-feed.ts'
import { createMessageFeed, messageRevisionSql } from '../server/utils/message-feed.ts'
import { createMessageCounter, messageFilters, messageSql, storedMessage } from '../server/utils/message-query.ts'

const rule:Visibility = { sensors:'1',ips:'192.0.2.0/24',numbers:'1001, +7495%',proxy:true,combine:'all' }
const personal:Visibility = { ...rule,sensors:'',ips:'',numbers:'200%' }
const time='2026-12-17 01:00:00'
const now=Date.parse('2026-12-17T01:10:00Z')

test('SIP history applies both scopes to counts, key lookups and revision on both tables', async t=>{
  const sqlite=new DatabaseSync(':memory:')
  const db=new Kysely({ dialect:new SqliteDialect({database:{
    close:()=>sqlite.close(),
    prepare(sql:string) {
      const statement=sqlite.prepare(sql)
      return {reader:true, all:(values:(string|number)[])=>statement.all(...values)}
    }
  } as unknown as DatabaseSync}) })
  t.after(()=>db.destroy())
  sqlite.function('inet_ntoa',ip=>ip)
  sqlite.function('concat_ws',(sep,a,b)=>[a,b].join(String(sep)))
  sqlite.exec(`
    CREATE TABLE message(ID,calldate,id_sensor,caller,called,sipcallerip,sipcalledip,spool_index,
      lastSIPresponseNum,caller_domain,called_domain,fbasename,response_time,content_length);
    CREATE TABLE sip_msg(ID,time,id_sensor,number_src,number_dst,ip_src,ip_dst,spool_index,type,port_src,
      port_dst,domain_src,domain_dst,callid,cseq,response_duration_ms,request_repetition,request_content_length,
      time_us,flags,response_number);
    INSERT INTO message VALUES (1,'${time}',null,'1001','2001',3221225984,1,0,200,'','','',0,0);
  `)
  const insert=sqlite.prepare('INSERT INTO sip_msg(ID,time,id_sensor,number_src,number_dst,ip_src,ip_dst,type) VALUES (?,?,?,?,?,?,?,?)')
  insert.run(2,time,1,'+7495123','2002',1,3221226239,8)
  insert.run(3,time,1,'2003','1001',3221225984,1,7)
  insert.run(4,time,1,'1001','2004',3221225984,1,9)
  insert.run(5,time,2,'1001','2002',3221225984,1,8)
  insert.run(6,time,1,'10010','2002',3221225984,1,8)
  insert.run(7,time,1,'1001','2002',3221226240,1,8)
  insert.run(8,time,1,'1001','3002',3221225984,1,8)
  insert.run(9,time,1,'1001','2002',3221225984,1,1)
  sqlite.exec("INSERT INTO message(ID,calldate,id_sensor,caller,called,sipcallerip) VALUES (10,'"+time+"',1,'1001','3002',3221225984)")
  const read=(query:RawBuilder<unknown>)=>{
    const q=query.compile(db)
    return sqlite.prepare(q.sql).all(...q.parameters as (string|number)[])
  }
  const both=[rule,personal]
  const count=(scopes:Visibility[],sensorId?:number)=>read(messageSql({page:1,sensorId},now,scopes).count)[0]!.total
  assert.equal(count([]),9)
  assert.equal(count([],1),7)
  assert.equal(count(both),3)
  assert.equal(read(storedMessage({id:'1',method:'MESSAGE',time},both)).length,0)
  assert.equal(read(storedMessage({id:'1',method:'MESSAGE',time},[])).length,1)
  sqlite.exec('UPDATE message SET id_sensor=1 WHERE ID=1')
  sqlite.exec(`UPDATE sip_msg SET domain_src='edge',domain_dst='east',cseq=0,callid='AbC:7';
    UPDATE message SET caller_domain='edge',called_domain='west',fbasename='AbC:7'`)
  sqlite.exec('PRAGMA case_sensitive_like=ON')
  installRegexp(sqlite)
  const filtered=(headerRule:string,scopes:Visibility[]=both)=>read(messageSql(messageFilters.parse({headerRule}),now,scopes).count)[0]!.total
  assert.equal(filtered('From.domain:ed%'),4)
  assert.equal(filtered('To.domain:west'),1)
  assert.equal(filtered('From.user:1001'),2)
  assert.equal(filtered('To.user:200%,!2001'),2)
  assert.equal(filtered('CSeq:0'),3)
  assert.equal(filtered('CSeq:!1'),3)
  assert.equal(filtered('CSeq:%',[]),7)
  sqlite.exec("UPDATE sip_msg SET callid=null WHERE ID=2; UPDATE sip_msg SET callid='' WHERE ID=3")
  // The MySQL binary collation needs a live server. SQLite supports an equivalent named collation below.
  const callCount=(headerRule:string)=>{
    const query=messageSql(messageFilters.parse({headerRule}),now,both).count.compile(db)
    return sqlite.prepare(query.sql.replaceAll('utf8mb4_bin','binary')).get(...query.parameters as (string|number)[])!.total
  }
  assert.equal(callCount('Call-ID:R(^AbC:7$)'),1)
  assert.equal(callCount('Call-ID:R(^abc:7$)'),0)
  assert.equal(callCount('Call-ID:!no'),1)
  sqlite.exec('PRAGMA case_sensitive_like=OFF')
  assert.equal(count(both),4)
  assert.equal(count(both,1),4)
  assert.equal(count(both,2),0)
  assert.equal(count([{...rule,combine:'any'},personal]),6)
  assert.equal(count([rule,{...personal,sensors:'2'}]),0)
  assert.deepEqual([1,2].filter(visibleSensors(both)),[1])
  for (const [i,method] of messageMethods.entries()) {
    const key={method,time,id:String(i+1)}
    assert.equal(read(storedMessage(key,both)).length,1)
    assert.equal(read(storedMessage(key,[{...rule,sensors:'2'}])).length,0)
    assert.equal(read(messageSql({page:2,method},now,both).count)[0]!.total,1)
  }
  assert.equal(read(storedMessage({id:'10',method:'MESSAGE',time},both)).length,0)
  assert.equal(read(storedMessage({id:'6',method:'OPTIONS',time},both)).length,0)
  assert.equal(read(messageRevisionSql(both,now))[0]!.revision,'1/4')
  assert.equal(read(messageRevisionSql([{...rule,sensors:'3'}],now))[0]!.revision,'0/0')
  insert.run(12,time,1,'2002','1001',3221225984,1,8)
  assert.equal(read(messageRevisionSql(both,now))[0]!.revision,'1/12')
  insert.run(13,'2026-12-14 23:59:59',1,'2002','1001',3221225984,1,8)
  sqlite.exec("INSERT INTO message (ID,calldate,id_sensor,caller,called,sipcallerip,sipcalledip) VALUES (14,'2026-12-14 23:59:59',1,'1001','2001',3221225984,1)")
  assert.equal(read(messageRevisionSql(both,now))[0]!.revision,'1/12')
  assert.equal(read(messageRevisionSql([],now))[0]!.revision,'14/13')
  sqlite.exec(`ALTER TABLE message ADD COLUMN vlan INTEGER;
    ALTER TABLE message ADD COLUMN custom_header__Dept TEXT;
    ALTER TABLE sip_msg ADD COLUMN vlan INTEGER;
    UPDATE message SET vlan=0,custom_header__Dept='red' WHERE ID=1;
    UPDATE sip_msg SET vlan=0 WHERE ID IN(2,3,5);
    UPDATE sip_msg SET vlan=12 WHERE ID=4;`)
  const tagged:Visibility={...rule,ips:'',numbers:'',vlans:[0]}
  assert.equal(count([tagged]),3)
  assert.equal(read(messageRevisionSql([tagged],now))[0]!.revision,'1/3')
  assert.equal(read(storedMessage({id:'4',method:'NOTIFY',time},[tagged])).length,0)
  const blue={...tagged,messageHeaders:[{key:'custom_header__Dept',pattern:'blue',level:0}]}
  assert.equal(count([blue]),2)
  assert.equal(read(messageRevisionSql([blue],now))[0]!.revision,'0/3')
  assert.equal(read(storedMessage({id:'1',method:'MESSAGE',time},[blue])).length,0)
  assert.equal(read(storedMessage({id:'2',method:'OPTIONS',time},[blue])).length,1)
  assert.equal(count([{...blue,combine:'any'}]),3)
  const outside={...tagged,vlans:[12],numbers:'+7495123'}
  assert.equal(count([outside]),0)
  assert.equal(count([{...outside,combine:'any'}]),2)
  const counter=createMessageCounter()
  const check=async (at:number,policies:Visibility[],method?:'OPTIONS')=>{
    const params={page:1,method}
    const expected=read(messageSql(params,at,policies).count)[0]!.total
    assert.equal(await counter(db,params,at,policies,true),expected)
  }
  insert.run(15,'2026-12-16 01:10:01',1,'1001','2002',3221225984,1,8)
  insert.run(16,'2026-12-17 01:10:02',1,'1001','2002',3221225984,1,8)
  for(const policy of [both,[]]) {
    await check(now,policy)
    await check(now,policy,'OPTIONS')
  }
  insert.run(17,time,1,'1001','2002',3221225984,1,8)
  insert.run(18,time,2,'1001','2002',3221225984,1,8)
  for(const at of [now,now+1000,now+5000,now+30000]) for(const policy of [both,[]]) {
    await check(at,policy)
    await check(at,policy,'OPTIONS')
  }
  sqlite.exec('delete from sip_msg')
  assert.equal(await counter(db,{page:1},now+31000,both,false),count(both))
  await check(now+32000,both)
})

test('history subscribers share work only within the same policy and ignore hidden insertions',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let global='1/2',visible='1/1',reads=0
  const feed=createMessageFeed(async scopes=>{reads++;return scopes.length ? visible : global},10)
  const all:string[]=[],a:string[]=[],b:string[]=[]
  const owner=feed(p=>all.push(p))
  const stop=feed(p=>a.push(p),[rule])
  await setImmediate()
  const second=feed(p=>b.push(p),[{...rule}])
  assert.equal(reads,2)
  assert.equal(JSON.parse(a[0]!).revision,historyDigest('1/1'))
  assert.notDeepEqual(a,all)
  global='1/3'
  t.mock.timers.tick(10)
  await setImmediate()
  assert.equal(all.length,2)
  assert.equal(a.length,1)
  stop()
  visible='1/4'
  t.mock.timers.tick(10)
  await setImmediate()
  assert.equal(b.length,2)
  assert.equal(a.length,1)
  // The random digest can itself contain "1001". Verify the entire public frame.
  assert.deepEqual(b.map(frame=>JSON.parse(frame)),['1/1','1/4'].map(version=>({
    channel:'messages.history',available:true,revision:historyDigest(version),
  })))
  second();owner()
  t.mock.timers.tick(20)
  assert.equal(reads,6)
})
