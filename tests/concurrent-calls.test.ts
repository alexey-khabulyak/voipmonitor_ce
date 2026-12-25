import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { concurrentEvents, concurrentQuery, concurrentReport } from '../server/utils/concurrent-calls.ts'
import { cdrChartRequest, chartRequest } from '../shared/cdrCharts.ts'
import { canVisit, type Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { Visibility } from '../shared/visibility.ts'

const start = Date.parse('2026-12-17T23:59:30Z')
const iso = (s: number) => new Date(start + s * 1000).toISOString().replace('.000Z', 'Z')
const date = (s: number) => iso(s).slice(0, 19).replace('T', ' ')
const leg = (a: number, b: number) => ({ calldate: date(a - 5), callend: date(b), connect_duration: b - a })
function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  sqlite.function('timestampdiff', (unit, a, b) =>
    (Date.parse(String(b).replace(' ', 'T') + 'Z') - Date.parse(String(a).replace(' ', 'T') + 'Z')) * (unit==='second'?0.001:1000))
  sqlite.function('greatest', (a,b,c) => Math.max(Number(a),Number(b),Number(c)))
  sqlite.function('least', (a,b) => Math.min(Number(a),Number(b)))
  sqlite.exec('CREATE TABLE cdr(calldate TEXT,callend TEXT,connect_duration INTEGER,id_sensor INTEGER,caller TEXT,called TEXT,lastSIPresponseNum INTEGER)')
  const query = (extra = {}, rules: Visibility[] = []) => {
    const filters = chartRequest.parse({from:iso(0),to:iso(125),...extra})
    const events = concurrentEvents(db, concurrentQuery(db,filters,rules),start,start+125000).compile()
    const sql = events.sql.replaceAll(/timestampdiff\((microsecond|second),/g, "timestampdiff('$1',")
    return sqlite.prepare(sql).all(...events.parameters as (string|number)[]) as unknown as Parameters<typeof concurrentReport>[3]
  }
  return { db, sqlite, query }
}

async function report(rows: ReturnType<typeof leg>[]) {
  const { db, sqlite, query } = fixture()
  try {
    const insert = sqlite.prepare('INSERT INTO cdr(calldate,callend,connect_duration) VALUES(?,?,?)')
    for (const row of rows) insert.run(row.calldate, row.callend, row.connect_duration)
    const events = query()
    if (rows.length === 100001) assert.equal(Array.from(events as Iterable<unknown>).length, 2)
    return (await concurrentReport(start, start+125000, 60, events))!
  } finally { await db.destroy() }
}

test('ordinary concurrency counts overlapping legs separately and accepts only active chart options', async () => {
  const calls = await report([leg(0, 30), leg(0, 30), leg(5, 15)])
  assert.equal(calls.peak, 3)
  assert.equal(calls.legs, 3)
  const filters = { from: iso(0), to: iso(125), overlap: true }
  assert.ok(cdrChartRequest.safeParse(filters).success)
  assert.equal(cdrChartRequest.safeParse({ ...filters, license: true }).success, false)
})

test('immediate ACD weights overlapping legs equally and excludes boundary hangups', async () => {
  const values = await report([leg(-30, 60), leg(40, 100)])
  assert.deepEqual(values.points.map(p => p.immediate), [75, 60, null])
})

test('concurrency counts active legs, simultaneous changes and partial windows with time weighting', async () => {
  const result = await report([leg(-30, 30), leg(30, 60), leg(20, 40), leg(60, 130), leg(120, 125),
    leg(-5, 0), leg(125, 130), leg(20, 20)])
  assert.equal(result.legs, 5)
  assert.deepEqual(result.points.map(p => [p.minimum, p.average, p.peak, p.peakAt]), [
    [1, 80/60, 2, start + 20000], [1, 1, 1, start + 60000], [2, 2, 2, start + 120000],
  ])
  assert.equal(result.average, 150/125)
  assert.equal(result.peakAt, start + 20000)
  assert.equal(result.minimum, 1)
  assert.equal(result.peak, 2)
  assert.equal(result.points[2]!.to, start + 125000)
  const carried = await report([leg(-300, 180)])
  assert.equal(carried.minimum, 1)
  assert.equal(carried.peakAt, start)
  const empty = await report([])
  assert.ok(empty.points.every(p => p.peakAt === null && !p.peak && !p.minimum && !p.average))
  assert.equal(empty.peakAt, null)
  assert.equal((await report(Array(100001).fill(leg(0,30)))).peak,100001)
})

test('sweep matches an independent per-second count for unordered overlaps and idle periods', async () => {
  const intervals = Array.from({ length: 75 }, (_, i) => {
    const a = i * 31 % 94 - 17
    return [a, a + i % 23] as const
  })
  const result = await report(intervals.map(([a,b]) => leg(a,b)))
  const counts = Array.from({ length: 125 }, (_, i) => intervals.filter(([a,b]) => a <= i && i < b).length)
  for (const point of [...result.points, { ...result, from: start, to: start + 125000 }]) {
    const values = counts.slice((point.from - start) / 1000, (point.to - start) / 1000)
    assert.equal(point.minimum, Math.min(...values))
    assert.equal(point.peak, Math.max(...values))
    assert.equal(point.average, values.reduce((a,b) => a+b, 0) / values.length)
    assert.equal(point.peakAt, point.peak ? point.from + values.indexOf(point.peak) * 1000 : null)
  }
})

test('concurrent SQL intersects user/group visibility with SIP and number filters before counting', async () => {
  const {db,sqlite,query} = fixture()
  const insert = sqlite.prepare('INSERT INTO cdr VALUES(?,?,?,?,?,?,?)')
  for (const [a,b,talk,sensor,number,sip] of [
    [-60, 10, 30, 1, '1001', 200], [5, 20, 10, 1, '1001', null], [0, 10, 8, 2, '1001', 200],
    [0, 10, 8, 1, '3000', 200], [0, 10, 8, 1, '1001', 487], [0, 10, null, 1, '1001', 486],
    [0, 10, 0, 1, '1001', 200], [-50, 0, 10, 1, '1001', 200], [0, 135, 10, 1, '1001', 200],
  ] as const) insert.run(date(a), date(b), talk, sensor, number, '220', sip)
  const scope: Visibility = { sensors: '1', numbers: '', ips: '', combine: 'all', proxy: false }
  const scopes = [scope, { ...scope, sensors: '', numbers: '10%' }]
  async function count(extra = {}, rules = scopes) {
    return (await concurrentReport(start,start+125000,60,query(extra,rules)))!.legs
  }
  try {
    assert.equal(await count({}, []), 4)
    assert.equal(await count(), 2)
    assert.equal(await count({ number: '22', sip: '2' }), 1)
    assert.equal(await count({ number: '300' }), 0)
    assert.equal(await count({ sip: '4' }), 0)
  } finally { await db.destroy() }
})

test('concurrent page and API require chart permission and allow scoped and masked statistics', () => {
  const user: Identity = { id: 'a', name: 'a', pending: false, grants: ['charts'], restricted: true, numberMask: 'hidden' }
  assert.ok(canVisit(user, '/concurrent'))
  assert.ok(!canVisit({ ...user, grants: ['calls'] }, '/concurrent'))
  assert.deepEqual(apiRights('/api/calls/concurrent', 'POST', {}, true, true), ['charts'])
  assert.equal(apiRights('/api/calls/concurrent', 'GET', {}), null)
})
