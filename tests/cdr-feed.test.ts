import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { Kysely, sql, SqliteDialect } from 'kysely'
import type { Visibility } from '../shared/visibility.ts'
import { cdrExpiry, createCdrVersion, recentCdrSql } from '../server/utils/cdr-feed.ts'
import type { Schema } from '../server/utils/db.ts'
import { createRevisionFeed, historyDigest } from '../server/utils/journal-feed.ts'

test('CDR updates obey both policies and detect late commits without disclosing keys', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely({ dialect:new SqliteDialect({ database:sqlite }) })
  t.after(() => db.destroy())
  t.mock.timers.enable({ apis:['setTimeout'] })
  sqlite.exec('create table cdr(ID integer,calldate text,id_sensor integer,caller text,called text)')
  const add = sqlite.prepare('insert into cdr values(?,?,?,?,?)')
  const time = '2026-12-17 01:00:00'
  const rule:Visibility = { sensors:'1', ips:'', numbers:'1001', combine:'all', proxy:false }
  const scopes = [rule, { ...rule, sensors:'', numbers:'200%' }]
  add.run(10,'2026-12-14 23:59:59',1,'1001','2001')
  add.run(11,'2026-12-15 00:00:00',1,'1001','2001')
  add.run(3,time,null,'1001','2001')
  let reads = 0, fail = false
  const read = async (policies:Visibility[]) => {
    reads++
    if (fail) throw new Error('offline')
    const q = recentCdrSql(policies,Date.parse('2026-12-17T23:59:59Z')).compile(db)
    return JSON.stringify(sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]))
  }
  assert.deepEqual(JSON.parse(await read(scopes)).map((row:{ ID:number }) => row.ID),[11])
  assert.deepEqual(JSON.parse(await read([])).map((row:{ ID:number }) => row.ID),[11,10,3])
  reads = 0
  const digest = historyDigest(await read(scopes))
  const subscribe = createRevisionFeed('cdr.history',read)
  const frames:string[] = []
  const stop = subscribe(frame => frames.push(frame),scopes)
  const tick = async () => { t.mock.timers.tick(5000); await setImmediate() }
  await setImmediate()
  assert.deepEqual(frames.map(f => JSON.parse(f)), [{ channel:'cdr.history', available:true, revision:digest }])
  const other = subscribe(frame => assert.equal(frame,frames[0]),scopes)
  assert.equal(reads,2)
  other()
  add.run(4,time,2,'1001','2001')
  add.run(5,time,1,'1001','3001')
  add.run(6,time,1,'10010','2001')
  await tick()
  assert.equal(frames.length,1)
  add.run(2,time,1,'2001','1001')
  await tick()
  assert.equal(frames.length,2)
  assert.notEqual(JSON.parse(frames[1]!).revision,digest)
  fail = true
  await tick()
  assert.deepEqual(JSON.parse(frames[2]!), { channel:'cdr.history', available:false })
  fail = false
  await tick()
  assert.equal(frames[3],frames[1])
  stop()
  const before = reads
  await tick()
  assert.equal(reads,before)
  for (let i=7;i<=41;i++) add.run(i,time,1,'1001','2001')
  assert.equal(JSON.parse(await read(scopes)).length,32)
})

// Kysely passes an array to better-sqlite3. The built-in Node driver takes
// positional arguments and needs an explicit reader flag for these SELECTs.
function readDialect(sqlite:DatabaseSync) {
  return new SqliteDialect({database:{
    close:()=>sqlite.close(),
    prepare(statement) {
      const stmt=sqlite.prepare(statement)
      return {reader:true,all:args=>stmt.all(...args as (string|number)[]),
        run(){throw Error('Unexpected write')},iterate(){throw Error('Unexpected stream')}}
    },
  }})
}

test('restricted revision checks scan a primary key range, retain visible keys and reconcile late commits',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T13:00:00Z')})
  const sqlite=new DatabaseSync(':memory:')
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({dialect:readDialect(sqlite),log:e=>queries.push(e.query)})
  t.after(()=>db.destroy())
  sqlite.exec('create table cdr(ID integer,calldate text,id_sensor integer,caller text,called text,primary key(ID,calldate))')
  const insert=sqlite.prepare('insert into cdr values(?,?,?,?,?)')
  const add=(id:number,sensor=1,caller='1001',date='2026-12-17 12:00:00')=>insert.run(id,date,sensor,caller,'2001')
  const hidden=(from:number,to:number)=>{for(let id=from;id<=to;id++)add(id,2)}
  const allowed:Visibility[]=[{sensors:'1',numbers:'1001',ips:'',combine:'all',proxy:false}]
  const read=createCdrVersion(()=>db)
  const ids=(version:string)=>JSON.parse(version).map((r:{ID:number})=>r.ID)
  add(1)
  hidden(100,1099)
  const first=await read(allowed)
  assert.deepEqual(ids(first),[1])
  assert.doesNotMatch(queries.at(-1)!.sql,/ID >= cast/)
  hidden(1100,1500)
  assert.equal(await read(allowed),first)
  const narrow=queries.at(-1)!
  assert.match(narrow.sql,/ID >= cast.*or cdr.ID in/)
  assert.deepEqual(narrow.parameters.slice(1,3),['972','1'])
  assert.match(narrow.sql,/hex\("cdr"\."caller"\)/)
  // Another policy must get its own baseline even if both use the same sensor.
  const other=[{...allowed[0]!,numbers:'3001'}]
  assert.deepEqual(ids(await read(other)),[])
  assert.doesNotMatch(queries.at(-1)!.sql,/ID >= cast/)
  add(1501,1,'3001')
  assert.deepEqual(ids(await read(other)),[1501])
  assert.equal(await read(allowed),first)
  // A permitted insertion followed by more than the overlap of hidden rows
  // before the next tick must still be detected. IDs are not necessarily unique.
  add(1502)
  hidden(1503,1800)
  add(1800,1,'1001','2026-12-17 11:00:00')
  assert.deepEqual(ids(await read(allowed)),[1800,1502,1])
  add(1790,1,'1001','2026-12-17 10:00:00')
  assert.deepEqual(ids(await read(allowed)),[1800,1790,1502,1])
  add(12)
  t.mock.timers.tick(59999)
  assert.deepEqual(ids(await read(allowed)),[1800,1790,1502,1])
  t.mock.timers.tick(1)
  assert.deepEqual(ids(await read(allowed)),[1800,1790,1502,12,1])
  assert.doesNotMatch(queries.at(-1)!.sql,/ID >= cast/)
  sqlite.exec('delete from cdr where ID=1')
  assert.deepEqual(ids(await read(allowed)),[1800,1790,1502,12])
  queries.length=0
  assert.equal(ids(await read()).length,32)
  assert.equal(queries.length,1)
  assert.doesNotMatch(queries[0]!.sql,/ID >= cast|calldate >=/)
})

test('a lost visible key refills the top 32, failures never advance the boundary and UTC rollover expires old keys',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T23:59:55Z')})
  const sqlite=new DatabaseSync(':memory:')
  const db=new Kysely<Schema>({dialect:readDialect(sqlite)})
  t.after(()=>db.destroy())
  sqlite.exec('create table cdr(ID integer,calldate text,id_sensor integer,primary key(ID,calldate))')
  const insert=sqlite.prepare("insert into cdr values(?,'2026-12-15 01:00:00',?)")
  for(let id=1;id<=300;id++) insert.run(id,id<=35?1:2)
  const scopes:Visibility[]=[{sensors:'1',numbers:'',ips:'',combine:'all',proxy:false}]
  const read=createCdrVersion(()=>db)
  const ids=async()=>JSON.parse(await read(scopes)).map((r:{ID:number})=>r.ID)
  assert.equal((await ids()).at(-1),4)
  sqlite.exec('delete from cdr where ID=10')
  assert.equal((await ids()).at(-1),3)
  insert.run(301,1)
  for(let id=302;id<=500;id++) insert.run(id,2)
  sqlite.exec('alter table cdr rename column id_sensor to unavailable')
  await assert.rejects(read(scopes))
  sqlite.exec('alter table cdr rename column unavailable to id_sensor')
  assert.equal((await ids())[0],301)
  t.mock.timers.tick(5000)
  assert.deepEqual(await ids(),[])
})

test('CDR refresh deadline respects inclusive seconds, empty results and mixed template periods', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely({ dialect:new SqliteDialect({database:sqlite}) })
  t.after(() => db.destroy())
  sqlite.exec('create table cdr(calldate text)')
  sqlite.function('least',(a,b) => Math.min(Number(a),Number(b)))
  sqlite.function('timestampdiff',(_unit,base,date) =>
    (Date.parse(String(date)+'Z') - Date.parse(String(base)+'T00:00:00Z'))/1000)
  const now = Date.parse('2026-12-18T12:00:00.900Z')
  const expiry = (periods:{ hours?:number }[], at=now) => {
    const q = sql`select ${cdrExpiry(periods,at)} as expiry from cdr`.compile(db)
    return sqlite.prepare(q.sql.replaceAll('timestampdiff(second,',"timestampdiff('second',"))
      .get(...q.parameters as (string|number)[])?.expiry
  }
  assert.equal(expiry([{hours:24}]),null)
  sqlite.exec("insert into cdr values ('2026-12-01 01:00:00'),('2026-12-17 12:00:01'),('2026-12-18 11:00:00')")
  const second = Math.floor(now/1000)
  assert.equal(expiry([{}]),null)
  assert.equal(expiry([{hours:24}]),second+2)
  const groups = [{hours:1},{hours:24},{hours:24},{}]
  assert.equal(expiry(groups),second+1)
  assert.equal(expiry(groups,now+1000),second+2)
  assert.equal(expiry(groups,now+2000),second+23*3600+1)
  assert.equal(expiry([{hours:1}],now+1000),null)
})
