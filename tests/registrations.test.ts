import test from 'node:test'
import assert from 'node:assert/strict'
import { registrationFilters } from '../server/utils/filters.ts'
import { parseRegistrations, registrationState, remainingSeconds } from '../server/utils/registration-data.ts'
import { filterActive, registrationSql } from '../server/utils/registration-query.ts'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'

test('active registrations read sensor column order and skip total row', () => {
  const columns = ['ID','to_num','sipcallerip','sipcallerport','calldate','ua','state','expires']
  const rows = parseRegistrations(JSON.stringify([
    columns, [{ total: 1 }], [34, '101', 3221225985, 5060, '2026-12-17 07:04:33', 'Phone', 1, 180]
  ]))
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.source, '192.0.2.1:5060')
  assert.equal(rows[0]?.number, '101')
  assert.equal(rows[0]?.expires, 180)
  assert.deepEqual(parseRegistrations(JSON.stringify([columns])), [])
  assert.throws(() => parseRegistrations('{"error":"unavailable"}'))
})
test('only an OK with zero lifetime encodes a deregistration in register_state', () => {
  assert.equal(registrationState(1, 0), 6)
  assert.equal(registrationState(1, 120), 1)
  assert.equal(registrationState(1, null), 1)
  for (const state of [2,3,4,5,6]) assert.equal(registrationState(state, 0), state)
})

test('live registrations use the sensor deadline or UTC lifetime and exclude terminal states', () => {
  const updated = Date.parse('2026-12-17T18:25:55Z')
  const rows = parseRegistrations(JSON.stringify([
    ['ID', 'calldate', 'state', 'expires', 'expires_at'],
    [1, updated / 1000, 1, 120, updated / 1000 + 101],
    [2, '2026-12-17 18:25:41', 1, 29, null],
    [3, '2026-12-17 18:25:40', 3, null, '2026-12-17 18:26:12'],
    [4, '2026-12-17 18:25:40', 1, null, '0000-00-00 00:00:00'],
    [5, '2026-12-17 18:25:40', 1, 0],
    [6, '2026-12-17 18:25:40', 5, 0],
    [7, '2026-12-17 18:25:40', 6, 0],
    [8, '2026-12-17 18:25:40', 2, null],
  ]))
  assert.deepEqual(rows.map(row => row.id), ['1','2','3','4'])
  assert.deepEqual(rows.map(row => remainingSeconds(row.expiresAt, updated)), [101,15,17,null])
  assert.equal(remainingSeconds(rows[1]?.expiresAt, updated + 14500), 1)
  assert.equal(remainingSeconds(rows[1]?.expiresAt, updated + 19000), 0)
})

test('registration queries validate view, time, length and page', () => {
  assert.equal(registrationFilters.parse({}).view, 'active')
  for (const q of [{view:'cdr'}, {hours:123}, {search:'a'.repeat(101)}, {page:-1}])
    assert.equal(registrationFilters.safeParse(q).success, false)
})

test('registration filters reject incompatible period, state, sort and pagination parameters', () => {
  const from = '2026-12-17T18:25:40Z'
  const to = '2026-12-17T18:26:12Z'
  for (const q of [{from,to}, {view:'history',from}, {view:'history',from,to:from}, {view:'failed',from:to,to:from},
    {view:'history',from,to,hours:24}, {view:'history',state:'current'}, {state:'6'}, {view:'failed',state:'1'},
    {sensorId:'-1'}, {sensorId:'4294967296'}, {username:['a','b']}, {source:'x'.repeat(101)}, {sort:'id desc'},
    {dir:'random'}, {minAttempts:'2'}, {view:'failed',minAttempts:'0'}, {state:'constructor'}, {page:0}])
    assert.equal(registrationFilters.safeParse(q).success, false, JSON.stringify(q))
  assert.equal(registrationFilters.parse({view:'history',from,to,sensorId:'0'}).sensorId, 0)
})

test('active filters combine literal fields, sensor and expiry before sorting without changing the cache', () => {
  const time = '2026-12-17 18:25:40'
  const now = Date.parse('2026-12-17T18:26:10Z')
  const common = { username:'Test_100%', number:'001', domain:'Example.org', agent:'Phone ABC', time,
    registrar:'192.0.2.1:5060', counter:null, sensorId:1, state:1, expires:60, expiresAt:now + 30000 }
  const rows = [
    { ...common, id:'1-1', source:'192.0.2.10:1111' },
    { ...common, id:'1-2', source:'192.0.2.2:1111', expiresAt:now },
    { ...common, id:'2-1', source:'192.0.2.10:1111', sensorId:2 },
  ]
  const find = (args: object) => filterActive(rows, registrationFilters.parse(args), now).map(row => row.id)
  const all = {sensorId:'1', search:'Phone', username:'_100%', number:'00', domain:'exAMple',
    registrar:':5060', source:'192.0.', agent:'abc'}
  assert.deepEqual(find({...all, state:'current'}), ['1-1'])
  assert.deepEqual(find({...all, state:'due'}), ['1-2'])
  assert.deepEqual(find({...all, source:'10.0.'}), [])
  assert.deepEqual(find({...all, sort:'source', dir:'asc'}), ['1-2','1-1'])
  assert.deepEqual(find({sort:'value', dir:'asc'}), ['1-2','2-1','1-1'])
  assert.deepEqual(rows.map(row => row.id), ['1-1','1-2','2-1'])
})

test('history and failure counts share bound filters with paginated MySQL rows', () => {
  const db = new Kysely({ dialect:{
    createAdapter: () => new MysqlAdapter(), createDriver: () => new DummyDriver(),
    createIntrospector: db => new MysqlIntrospector(db), createQueryCompiler: () => new MysqlQueryCompiler(),
  } })
  for (const scenario of [{view:'history', state:'6'}, {view:'failed', minAttempts:'3'}]) {
    const q = registrationFilters.parse({ ...scenario, username:"test'%_", agent:'Phone', sensorId:'1', page:2,
      from:'2026-12-17T18:25:40Z', to:'2026-12-17T18:26:12Z', sort:'value', dir:'asc' })
    const query = registrationSql(q, Date.now(), 25)
    const rows = query.rows.compile(db), total = query.count.compile(db)
    assert.deepEqual(rows.parameters, [...total.parameters,25,25])
    assert.ok(!rows.sql.includes("test'%_") && total.parameters.includes("test'%_"))
    assert.match(total.sql, /created_at >= .*created_at < .*id_sensor = /)
    assert.match(total.sql, q.view === 'history' ? /r.state=1 and r.expires=0 then 6/ : /r.counter >= /)
    assert.match(rows.sql, /order by r.(counter|expires) asc, r.created_at desc, r.ID desc limit/)
  }
})
