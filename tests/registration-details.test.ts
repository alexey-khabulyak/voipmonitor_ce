import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect, type RawBuilder } from 'kysely'
import { detailParams, registrationKey, registrationAnchorSql, registrationMatchSql, relatedRegistrations } from '../server/utils/registration-details.ts'
import { registrationFile } from '../server/utils/registration-file.ts'
import { spoolPath } from '../server/utils/manager.ts'
import { parseRegistrations } from '../server/utils/registration-data.ts'
import { filterActive } from '../server/utils/registration-query.ts'
import { registrationFilters } from '../server/utils/filters.ts'
import { sipAddress } from '../shared/registrations.ts'

const key = { view:'history', id:'4', sensorId:'1', time:'2026-12-17 12:00:00' }
const sip = { fromNumber:'012', fromDomain:'example.org', fromName:'Test', toNumber:'User',
  contactNumber:'device1', contactDomain:'phone.test', realm:'lab' }
const row = { sip, source:'192.0.2.1:5060', registrar:'192.0.2.2:5060', domain:'Example.ORG' }

test('REGISTER filenames come from the sensor, including the UTC minute', () => {
  const fname = '1797534354511535'
  assert.ok(registrationKey.safeParse(key).success)
  for (const arg of [{fname}, {path:'reg'}, {tab:'calls'}, {id:'../1'}, {sensorId:'2',view:'active',id:'1-5'}])
    assert.ok(!registrationKey.safeParse({...key,...arg}).success)
  assert.equal(registrationFile({fname,spool:1}).status,'unsupported')
  assert.equal(registrationFile({fname,spool:0,expired:1}).status,'expired')
  assert.equal(registrationFile({fname,spool:0,expired:'0'}).status,'saved')
  assert.equal(registrationFile({fname:'0',spool:0}).status,'missing')
  const rows = parseRegistrations(JSON.stringify([['ID','calldate','state','fname'],['4',key.time,1,fname]]))
  const file = registrationFile(rows[0]?.capture)
  assert.equal(file.status,'saved')
  assert.equal(spoolPath(file.date,file.stem,'REG'),'2026-12-17/19/05/REG/'+fname+'.pcap')
  assert.ok(!JSON.stringify(filterActive(rows,registrationFilters.parse({}),Date.now())).includes(fname))
  for (const bad of ['sip','../reg','17975343545115359','1.75e+15']) {
    assert.equal(registrationFile({fname:bad,spool:null}).status,'unsupported')
    assert.throws(()=>spoolPath(file.date,bad,'REG'))
  }
})

test('registration detail keys, missing data and SIP field allowlist', () => {
  for (const invalid of [{sensorId:'-1'},{page:'0'},{time:'2026-02-31 00:00:00'},{tab:'other'},
    {scope:'all'},{id:'18446744073709551616'},{view:'active',id:'2-4'},{id:'1-4'}, {days:'365'}, {number:'new'},
    {scope:'subscriber',tab:'history'}, {scope:'contact',tab:'calls'}])
    assert.equal(detailParams.safeParse({...key,...invalid}).success,false)
  assert.ok(detailParams.safeParse({...key,view:'active',id:'1-4'}).success)
  assert.equal(sipAddress('001',''), '001')
  assert.equal(sipAddress('',''), '—')
  const rows = parseRegistrations(JSON.stringify([
    ['ID','calldate','state','from_num','from_domain','from_name','to_num','contact_num','contact_domain','digestrealm','authorization'],
    ['4',key.time,1,'012','example.org','Test','User','device1','phone.test','lab','PRIVATE'],
  ]))
  assert.deepEqual(rows[0]?.sip, sip)
  assert.ok(!JSON.stringify(rows).includes('PRIVATE'))
  assert.ok(!('sip' in filterActive(rows,registrationFilters.parse({}),Date.now())[0]!))
  for (const tab of ['history','calls','failed']) {
    const q = detailParams.parse({...key,tab})
    assert.equal(relatedRegistrations(q,{...row,domain:''}),undefined)
    assert.equal(relatedRegistrations(q,{...row,source:'192.0.2.1'}),undefined)
    assert.equal(relatedRegistrations(q,{...row,sip:{...sip,toNumber:''}}),undefined)
  }
})

test('same-side CDR comparison, separate devices, domains, sensor IDs and combined archive key', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.function('inet_aton', x=>x)
  sqlite.function('inet_ntoa', x=>x)
  sqlite.function('convert', x=>x)
  const db = new Kysely({ dialect:new SqliteDialect({database:sqlite}) })
  // SQLite strings are already UTF-8. Use its equivalent spelling of a binary cast.
  const read = <T>(query:RawBuilder<T>) => {
    const {sql,parameters} = query.compile(db)
    return sqlite.prepare(sql.replaceAll(' using utf8mb4','').replaceAll(' as binary',' as blob'))
      .all(...parameters as (string|number)[])
  }
  sqlite.exec(`
    CREATE TABLE cdr(ID,calldate,caller,called,caller_domain,called_domain,sipcallerip,sipcalledip,sipcallerport,sipcalledport,id_sensor,duration,lastSIPresponseNum);
    CREATE TABLE cdr_ua(id,ua);
    CREATE TABLE register_state(ID,created_at,id_sensor,to_num,to_domain,contact_num,contact_domain,sipcallerip,sipcalledip,sipcallerport INTEGER,sipcalledport INTEGER,ua_id,state,expires,from_num,digestrealm,fname,spool_index);
  `)
  const put=sqlite.prepare('insert into cdr values(?,?,?,?,?,?,?,?,?,?,?,60,200)')
  for(const [index,entry] of [
    ['User','X','example.org','other','192.0.2.1','192.0.2.2',5060,5060,1],
    ['X','User','other','example.org','192.0.2.2','192.0.2.1',5060,5060,1],
    ['User','X','other','example.org','192.0.2.1','192.0.2.2',5060,5060,1],
    ['User','X','example.org','other','192.0.2.2','192.0.2.1',5060,5060,1],
    ['user','X','example.org','other','192.0.2.1','192.0.2.2',5060,5060,1],
    ['User','X','example.org','other','192.0.2.1','192.0.2.2',5060,5060,2],
    ['User','X','example.org','other','192.0.2.1','192.0.2.2',5070,5060,1],
  ].entries())put.run(index+1,key.time,...entry)
  const calls = (scope:string) => read(relatedRegistrations(detailParams.parse({...key,tab:'calls',scope}),row)!.calls!)
  const policy = { sensors:'1',ips:'',numbers:'1001',combine:'all',proxy:false } as const
  const bySubscriber = detailParams.parse({...key,tab:'calls',scope:'subscriber'})
  assert.deepEqual(read(relatedRegistrations(bySubscriber,row,[policy])!.calls!),[])
  for (const scope of ['endpoint','subscriber'] as const) {
    const query = relatedRegistrations({...bySubscriber,scope},row)!.calls!.compile(db)
    assert.match(query.sql,/and \(c\.caller=\? or c\.called=\?\)/)
    assert.ok(query.parameters.includes('User'))
  }
  const unicode = {...row,sip:{...row.sip,toNumber:'Абонент'}}
  assert.doesNotMatch(relatedRegistrations(bySubscriber,unicode)!.calls!.compile(db).sql,/c\.caller=\?/)
  put.run(21,key.time,'Абонент','X','EXAMPLE.ORG','other','192.0.2.1','192.0.2.2',5060,5060,1)
  assert.deepEqual(read(relatedRegistrations(bySubscriber,unicode)!.calls!).map(c=>c.ID),[21])
  assert.deepEqual(calls('endpoint').map(r=>r.ID),[2,1])
  assert.deepEqual(calls('subscriber').map(r=>[r.ID,r.endpoint]),[[7,0],[4,0],[2,1],[1,1]])
  const insert=sqlite.prepare("insert into register_state values(?,?,?,'User',?,?,'phone.test','192.0.2.1','192.0.2.2',?,5060,1,1,0,'012','lab','1797534354511535',NULL)")
  insert.run(4,key.time,1,'example.org','device1',5060)
  insert.run(4,'2026-11-17 12:00:00',1,'example.org','device1',5060)
  insert.run(5,key.time,2,'example.org','device1',5060)
  insert.run(6,key.time,1,'other','device1',5060)
  insert.run(7,key.time,1,'example.org','device2',5060)
  insert.run(8,key.time,1,'example.org','device1',5070)
  assert.equal(read(registrationAnchorSql(detailParams.parse(key))).length,1)
  const events=read(relatedRegistrations(detailParams.parse({...key,tab:'history'}),row)!.events!)
  assert.deepEqual(events.map(r=>[r.id,r.state]),[[4,6]])
  const contact=detailParams.parse({...key,tab:'history',scope:'contact'})
  assert.deepEqual(read(relatedRegistrations(contact,row)!.events!).map(r=>r.id),[8,4])
  assert.equal(relatedRegistrations(contact,{...row, sip:{...sip,contactNumber:''}}),undefined)
  assert.equal(read(relatedRegistrations(contact,{...row, source:'192.0.2.3:5060'})!.events!).length,0)
  const masked = [{ ...policy, numbers:'', numberMask:'last2' as const }]
  const [match] = read(registrationMatchSql(contact,masked))
  assert.deepEqual(Object.keys(match!).sort(),['contactDomain','contactNumber','domain','registrar','source','toNumber'])
  assert.equal(read(registrationMatchSql(contact,[...masked,policy])).length,0)
  sqlite.exec("INSERT INTO cdr_ua VALUES(1,'Private phone')")
  sqlite.exec('CREATE TABLE register_failed AS SELECT *, 3 as counter FROM register_state')
  for (const tab of ['history','failed'] as const) {
    const q = { ...contact, tab }
    assert.equal(read(relatedRegistrations(q,row)!.events!)[0]!.agent,'Private phone')
    const hits = read(relatedRegistrations(q,row,masked)!.events!)
    assert.deepEqual(hits.map(r=>r.id),[8,4])
    assert.deepEqual(Object.keys(hits[0]!).sort(),['counter','expires','id','source','state','time'])
    assert.equal(hits[0]!.counter,tab === 'failed' ? 3 : null)
    assert.equal(read(relatedRegistrations({...q,page:2},row,masked)!.events!).length,0)
    assert.deepEqual(read(relatedRegistrations({...q,scope:'endpoint'},row,masked)!.events!).map(r=>r.id),[4])
    assert.equal(read(relatedRegistrations(q,row,[...masked,policy])!.events!).length,0)
  }
  // Rows saved before the sensor had an ID are addressed without sensorId and match only NULL.
  const { sensorId, ...legacy } = key
  assert.ok(registrationKey.safeParse(legacy).success)
  assert.equal(registrationKey.safeParse({...legacy,view:'active',id:'1-4'}).success,false)
  assert.equal(read(registrationAnchorSql(detailParams.parse(legacy))).length,0)
  insert.run(4,key.time,null,'example.org','device1',5060)
  const legacyQuery = registrationAnchorSql(detailParams.parse(legacy),[policy])
  assert.equal(read(legacyQuery).length,0)
  assert.deepEqual(read(relatedRegistrations(contact,row,[policy])!.events!),[])
  put.run(9,key.time,'User','X','example.org','other','192.0.2.1','192.0.2.2',5060,5060,null)
  assert.equal(read(registrationAnchorSql(detailParams.parse(legacy))).length,1)
  assert.deepEqual(read(relatedRegistrations(detailParams.parse({...legacy,tab:'history'}),row)!.events!).map(r=>r.id),[4])
  assert.deepEqual(read(relatedRegistrations(detailParams.parse({...legacy,tab:'calls'}),row)!.calls!).map(r=>r.ID),[9])
  assert.equal(read(registrationAnchorSql(detailParams.parse(key))).length,1)
  put.run(10,key.time,'User','1001','example.org','other','192.0.2.1','192.0.2.2',5060,5060,1)
  assert.deepEqual(read(relatedRegistrations(bySubscriber,row,[policy])!.calls!).map(c=>c.ID),[10])
  await db.destroy()
})
