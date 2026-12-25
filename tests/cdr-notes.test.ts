import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { nativeNoteAccess, nativeNoteMarkers, notePermissions } from '../server/utils/native-notes.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { noteChange } from '../server/utils/cdr-notes.ts'
import { historyOptions, historyStatsOptions, subscriberHistory, subscriberStats } from '../server/utils/call-history.ts'

test('notes reject empty or oversized text, foreign keys and unversioned changes', () => {
  const create = { action: 'create', body: '  Пример\n#2  ' }
  const edit = { action: 'edit', id: '18446744073709551615', revision: 1, body: 'ok' }
  assert.deepEqual(noteChange.parse(create), { action: 'create', body: 'Пример\n#2' })
  assert.deepEqual(noteChange.parse(edit), edit)
  for (const invalid of [{ ...create, body: '  ' }, { ...create, body: 'a'.repeat(2001) },
    { ...create, cdr_id: '8' }, { ...edit, id: '18446744073709551616' }, { ...edit, revision: 0 },
    { ...edit, revision: 1.1 }, { action: 'delete', id: '1' }, { ...edit, action: 'delete' }]) {
    assert.equal(noteChange.safeParse(invalid).success, false)
  }
})

test('note mutations require an explicit grant, unmasked CDR and matching storage revisions', () => {
  const path = '/api/calls/1/notes'
  assert.deepEqual(apiRights(path,'GET',{},true),['calls','details'])
  assert.deepEqual(apiRights(path,'POST',{},true),['calls','details','writeNotes'])
  assert.equal(apiRights(path,'POST',{},true,true),null)
  assert.equal(apiRights(path,'DELETE',{}),null)
  const change = {action:'edit',id:'1',revision:'a'.repeat(64),body:'text'}
  assert.deepEqual(noteChange.parse(change),change)
  assert.ok(!noteChange.safeParse({...change,revision:'a'.repeat(63)}).success)
})

test('native note capabilities depend on the complete projection and granted operations', () => {
  assert.equal(notePermissions([],false),null)
  const names = ['id','cdr_id','note','created_at','changed_at','created_user_name','changed_user_name','changed_uid',
    'attachment_name','attachment_type','attachment_size','attachment_content','attachment_th_size','attachment_th_content']
  const rows = names.map(name => ({name,rightsList:'select'}))
  assert.throws(() => notePermissions(rows.slice(1),false))
  assert.deepEqual(notePermissions(rows,false),{create:false,edit:false,remove:false})
  for (const row of rows) row.rightsList = row.name==='changed_uid' ? 'select,insert' : 'select,insert,update'
  assert.deepEqual(notePermissions(rows,true),{create:true,edit:false,remove:true})
})

test('native note indicators exclude ambiguous IDs even when only one occurrence is visible', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = historyDb(sqlite)
  t.after(() => db.destroy())
  const calldate = '2026-01-03 00:00:00'
  sqlite.exec(`CREATE TABLE cdr(ID TEXT,calldate TEXT);
    CREATE TABLE cdr_note(cdr_id INTEGER);
    INSERT INTO cdr VALUES ('1','2026-01-03 00:00:00'),('1','2026-01-02 00:00:00'),
      ('2','2026-01-03 00:00:00'),('3','2026-01-02 00:00:00'),('4','2026-01-03 00:00:00');
    INSERT INTO cdr_note VALUES (1),(2),(2),(3);`)
  assert.deepEqual(await nativeNoteMarkers(db,[]),[])
  const markers = await nativeNoteMarkers(db,['1','2','3','4'].map(ID => ({ID,calldate})))
  assert.deepEqual(markers,['#cdr-2-20260103000000'])
})

test('subscriber history matches whole numbers in both directions, anchors time at the leg and pages stably', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, duration INTEGER, lastSIPresponseNum INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-01-03 00:00:00','00%','022',0,200),
      ('2','2026-01-03 00:00:00','022','00%',0,200),
      ('3','2026-01-02 00:00:00','00%','022',0,200),
      ('4','2026-01-01 23:59:59','00%','022',0,200),
      ('5','2026-01-03 00:00:01','00%','022',0,200),
      ('6','2026-01-02 12:00:00','003','022',0,200),
      ('1','2026-01-02 11:00:00','X','00%',0,200);`)
  const db = historyDb(sqlite)
  const leg = { ID: '1', calldate: '2026-01-03 00:00:00', caller: '00%', called: '022' }
  const run = (side: string, days = '1', page = 1) => subscriberHistory(db, leg, historyOptions.parse({ side, days, page, period:'before' }))
  const ids = async (side: string, days = '1') => (await run(side, days)).rows.map(r => r.ID)
  try {
    assert.deepEqual(await ids('a'), ['2','1','3'])
    assert.deepEqual(await ids('b'), ['2','6','3'])
    assert.deepEqual(await ids('pair'), ['2','3'])
    assert.deepEqual(await ids('pair','7'), ['2','3','4'])
    assert.throws(() => historyOptions.parse({ side: 'a', days: '60', page: '0' }))
    const insert = sqlite.prepare("INSERT INTO cdr VALUES (?, '2026-01-02 22:00:00', '00%', '022', 1, 200)")
    for (let i = 10; i < 25; i++) insert.run(String(i))
    const first = await run('pair')
    const second = await run('pair', '1', 2)
    assert.equal(first.more, true)
    assert.equal(second.more, false)
    assert.equal(new Set([...first.rows, ...second.rows].map(r => r.ID)).size, 17)
  } finally { await db.destroy() }
})

function historyDb(sqlite: DatabaseSync) {
  // Kysely passes positional parameters as an array, node:sqlite expects varargs.
  return new Kysely<Schema>({ dialect: new SqliteDialect({ database: {
    close: () => sqlite.close(),
    prepare(sql: string) {
      const statement = sqlite.prepare(sql)
      return { reader: true, all: (values: (string | number)[]) => statement.all(...values) }
    }
  } as unknown as DatabaseSync }) })
}

test('history bounds keep fractional times and distinguish earlier legs in the same second', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = historyDb(sqlite)
  t.after(() => db.destroy())
  sqlite.exec(`CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, duration INTEGER, lastSIPresponseNum INTEGER, connect_duration INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-01-03 10:00:00.123455','a','b',5,200,4),
      ('1','2026-01-03 10:00:00.123456','a','b',5,200,4),
      ('1','2026-01-03 10:00:00.123457','a','b',5,200,4),
      ('2','2026-01-02 10:00:00.123455','a','b',5,200,4);`)
  const leg = {ID:'1', calldate:'2026-01-03 10:00:00.123456', caller:'a', called:'b'}
  const opts = { side:'a', days:'1',period:'before' } as const
  const list = await subscriberHistory(db,leg,{ ...opts, page:1 })
  assert.equal(list.to,leg.calldate)
  assert.deepEqual(list.rows.map(row=>row.calldate),['2026-01-03 10:00:00.123455'])
  const stats = await subscriberStats(db,leg,{ ...opts, zone:'UTC' })
  assert.equal(stats.total.calls,1)
})

test('masked history and statistics match original parties and apply both scopes before paging', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = historyDb(sqlite)
  t.after(() => db.destroy())
  sqlite.function('char_length', s => String(s).length)
  sqlite.function('least',(a,b) => Math.min(Number(a),Number(b)))
  sqlite.function('regexp',(pattern,value) => Number(new RegExp(String(pattern)).test(String(value))))
  sqlite.exec(`CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, duration INTEGER, lastSIPresponseNum INTEGER,
    connect_duration INTEGER, id_sensor INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-01-03 10:00:00','1001','1002',10,200,5,1),
      ('2','2026-01-03 09:00:00','1002','1001',15,200,7,1),
      ('3','2026-01-03 11:00:00','2001','2002',20,200,12,1),
      ('4','2026-01-03 11:00:00','1001','1002',20,200,12,2),
      ('5','2026-01-03 11:00:00','1001','2002',20,200,12,1),
      ('6','2026-01-03 11:00:00','2001','1002',20,200,12,1);`)
  const insert = sqlite.prepare("INSERT INTO cdr VALUES (?, '2026-01-03 10:05:00', '1001', '1002', 0, 486, NULL, 1)")
  for (let i=10; i<24; i++) insert.run(String(i))
  const leg = { ID:'1', calldate:'2026-01-03 10:00:00', caller:'1001', called:'1002' }
  const group = { sensors:'1', ips:'', numbers:'', proxy:false, combine:'all', numberMask:'last2' } as const
  const scopes = [group,{ ...group, sensors:'', numbers:'1002', numberMask:'last4' as const }]
  for (const side of ['a','b','pair'] as const) {
    const opts = { side, days:'1', period:'around' } as const
    const list = (page:number) => subscriberHistory(db,leg,{ ...opts, page },scopes)
    const first = await list(1), last = await list(2)
    assert.ok(first.more && !last.more)
    const rows = [...first.rows,...last.rows]
    assert.equal(rows.length,side === 'b' ? 17 : 16)
    assert.deepEqual(rows.slice(-2).map(r=>[r.ID,r.caller,r.called]),[['1','****01','****02'],['2','****02','****01']])
    assert.doesNotMatch(JSON.stringify(rows),/1001|1002|2001|2002/)
    const stats = await subscriberStats(db,leg,{ ...opts, zone:'UTC' },scopes)
    assert.equal(stats.total.calls,rows.length)
    assert.equal(stats.total.answered,side === 'b' ? 3 : 2)
    const hidden = await subscriberHistory(db,leg,{ ...opts, page:1 },[{ ...group, numberMask:'hidden' }])
    assert.ok(hidden.rows.every(row=>row.caller==='****' && row.called==='****'))
    assert.throws(() => historyOptions.parse({ ...opts, page:1, number:'1001' }))
    assert.throws(() => historyStatsOptions.parse({ ...opts, zone:'UTC', caller:'1001' }))
  }
})

test('subscriber rates use all pages, both directions, actual talk time and weighted totals', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, connect_duration INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-01-08 12:00:00','001','002',999),
      ('2','2026-01-08 12:00:00','002','001',0),
      ('3','2026-01-07 20:59:59','001','002',NULL),
      ('4','2026-01-07 21:00:00','001','003',5),
      ('5','2026-01-08 12:00:01','001','002',999),
      ('6','2026-01-01 11:59:59','001','002',999),
      ('7','2026-01-01 12:00:00','003','002',10);`)
  const db = historyDb(sqlite)
  const leg = { ID:'1', calldate:'2026-01-08 12:00:00', caller:'001', called:'002' }
  const run = (side: string, zone = 'Europe/Moscow') => subscriberStats(db, leg,
    historyStatsOptions.parse({ side, zone, days: '7', period:'before' }))
  try {
    assert.throws(() => historyStatsOptions.parse({ side:'a', days:'1', zone:'bogus' }))
    const pair = await run('pair')
    assert.deepEqual(pair.total, { calls:2, answered:1, asr:50, acd:0 })
    assert.equal(pair.points.length, 8)
    assert.equal(pair.points.at(-1)?.start, Date.parse('2026-01-07T21:00:00Z'))
    assert.equal(pair.points.at(-2)?.asr, 0)
    assert.equal(pair.points.at(-2)?.acd, null)
    assert.equal(pair.points[0]?.asr, null)
    assert.equal(pair.points[0]?.acd, null)
    assert.equal((await run('b')).points[0]?.acd, 10)
    assert.equal((await run('a')).points.at(-1)?.acd, 3)
    assert.equal((await run('a','UTC')).points.at(-1)?.acd, 0)
    const insert = sqlite.prepare("INSERT INTO cdr VALUES (?, '2026-01-03 02:00:00', '002', '001', 12)")
    for (let i=10; i<26; i++) insert.run(String(i))
    assert.deepEqual((await run('pair')).total, { calls:18, answered:17, asr:1700/18, acd:11 })
  } finally { await db.destroy() }
})

test('chart intervals cover every second exactly once across offset changes and empty history', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, connect_duration INTEGER)')
  const db = historyDb(sqlite)
  async function intervals(calldate: string, days: '1'|'7'|'30', zone = 'Europe/Berlin') {
    const { points, total } = await subscriberStats(db, { ID:'1', calldate, caller:'01', called:'02' },
      { side:'a', days, zone, period:'before' })
    assert.deepEqual(total, { calls:0, answered:0, asr:null, acd:null })
    assert.equal(points.at(-1)!.end, Date.parse(calldate.replace(' ','T') + 'Z'))
    assert.equal(points.at(-1)!.end - points[0]!.start, Number(days)*86400000)
    for (let i=1; i<points.length; i++) assert.equal(points[i-1]!.end + 1000, points[i]!.start)
    return points.map(p => (p.end - p.start + 1000)/1000)
  }
  try {
    assert.ok((await intervals('2026-03-30 11:00:00','7')).includes(23*3600))
    assert.ok((await intervals('2026-10-26 11:00:00','30')).includes(25*3600))
    assert.equal((await intervals('2026-10-25 11:00:00','1')).filter(v => v===3600).length, 24)
    assert.equal((await intervals('2026-03-30 11:00:00','1','Asia/Katmandu'))[0], 900)
  } finally { await db.destroy() }
})

test('recent subscriber history includes the open CDR and later calls across pages, with matching chart totals', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, duration INTEGER, lastSIPresponseNum INTEGER, connect_duration INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-01-03 07:00:00','001','002',10,200,5),
      ('3','2026-01-03 10:00:00','001','002',10,200,0),
      ('4','2026-01-03 20:00:01','001','002',10,200,10),
      ('5','2025-12-27 19:59:59','002','001',10,200,10);`)
  const db = historyDb(sqlite)
  const leg = { ID:'3', calldate:'2026-01-03 10:00:00', caller:'001', called:'002' }
  const insert = sqlite.prepare("INSERT INTO cdr VALUES (?, '2026-01-03 20:00:00', '002', '001', 0, 486, NULL)")
  for (let i=10; i<=30; i++) insert.run(String(i))
  try {
    for (const side of ['a','b','pair']) {
      const options = { side, days:'7', asOf:'2026-01-03T20:00:00Z' }
      const page = (page: number, period?: string) => subscriberHistory(db, leg,
        historyOptions.parse({ ...options, period, page }))
      const first = await page(1)
      const second = await page(2)
      assert.equal(first.to, '2026-01-03 20:00:00')
      assert.equal(first.more, true)
      assert.equal(second.more, false)
      assert.deepEqual(second.rows.slice(-2).map(row => row.ID), ['3','1'])
      const stats = await subscriberStats(db, leg, historyStatsOptions.parse({ ...options, zone:'UTC' }))
      assert.equal(stats.total.calls, first.rows.length + second.rows.length)
      assert.deepEqual(stats.total, { calls:23, answered:2, asr:200/23, acd:3 })
      assert.equal(stats.points.at(-1)?.end, Date.parse(options.asOf))
      assert.deepEqual((await page(1,'before')).rows.map(row => row.ID), ['1','5'])
      const centered = await page(1,'around')
      assert.equal(centered.from, '2025-12-30 22:00:00')
      assert.equal(centered.to, '2026-01-06 22:00:00')
      assert.equal(centered.rows[0]?.ID, '4')
    }
  } finally { await db.destroy() }
})

test('native note discovery shares only pending reads and retries after a change or failure',async()=>{
  const sqlite=new DatabaseSync(':memory:')
  sqlite.function('database',()=> 'test')
  sqlite.exec("attach database ':memory:' as information_schema; create table information_schema.columns(table_schema,table_name,column_name,privileges)")
  const db=new Kysely<Schema>({dialect:new SqliteDialect({database:sqlite})})
  try {
    const first=nativeNoteAccess(db)
    assert.equal(nativeNoteAccess(db),first)
    assert.equal(await first,null)
    sqlite.exec('drop table information_schema.columns')
    await assert.rejects(nativeNoteAccess(db),/columns/)
    sqlite.exec('create table information_schema.columns(table_schema,table_name,column_name,privileges)')
    assert.equal(await nativeNoteAccess(db),null)
  } finally { await db.destroy() }
})
