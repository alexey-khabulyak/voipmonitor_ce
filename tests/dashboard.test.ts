import { aggregates } from './rtp-aggregates.ts'
import { aggregateReportRows } from '../server/utils/report-data.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { dashboardData } from '../server/utils/dashboard.ts'
import { panelCsv } from '../app/lib/panel-csv.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { gridConfig, initialGrid, placePanel, dashboardRange, dashboardWindow, defaultDashboard, moveWidget, readDashboard } from '../shared/dashboard.ts'

test('panel placement respects bounds, neighbours and locks', () => {
  const { items } = defaultDashboard()
  const box = { column: 2, row: 1, width: 5, height: 7 }
  assert.ok(placePanel(items, items[0]!, box))
  assert.equal(placePanel(items, items[1]!, box), false)
  assert.equal(placePanel(items, items[1]!, { ...box, column: 9 }), false)
  items[0]!.locked = true
  assert.equal(placePanel(items, items[0]!, { ...box, row: 9 }), false)
})

test('chart panel keeps configured axes, line type and codec when restored', () => {
  const panel = { id: 'chart', wide: true, series: [{ metric: 'codec:0', type: 'line', axis: 'left' }] }
  assert.deepEqual(readDashboard(JSON.stringify({ ...defaultDashboard(), items: [panel] })).items, [panel])
})

test('custom grid sorting is limited to visible, unique metrics', () => {
  assert.ok(gridConfig.safeParse(initialGrid()).success)
  assert.equal(gridConfig.safeParse({ ...initialGrid(), sort:'mosA' }).success, false)
  assert.equal(gridConfig.safeParse({ ...initialGrid(), columns:['calls','calls'] }).success, false)
})

test('registration panel requires both rights and distinct states', () => {
  assert.deepEqual(apiRights('/api/dashboard-registrations', 'POST', {}), ['dashboard','registrations'])
  const panel = { id: 'register', wide: false, states: [1,2,5] }
  assert.deepEqual(readDashboard(JSON.stringify({ ...defaultDashboard(), items:[panel] })).items, [panel])
})

test('panel CSV quotes custom names, protects spreadsheet cells and preserves raw precision', () => {
  assert.equal(panelCsv([['=x', 'a"b', null, 0.000123]], 'ru'), '\uFEFF"\'=x";"a""b";"";"0,000123"\r\n')
  assert.equal(panelCsv([[1, 0.25]], 'ru-RU'), '\uFEFF"1";"0,25"\r\n')
  assert.equal(panelCsv([[1, 0.25]], 'en'), '\uFEFF"1","0.25"\r\n')
})

const range = { from: '2026-12-17T00:00:00Z', to: '2026-12-18T00:00:00Z' }

test('dashboard keeps a valid layout, restores an empty dashboard and rejects broken local state', () => {
  const saved = defaultDashboard()
  saved.refresh = 60
  saved.metric = 'acd'
  saved.period = range
  saved.items[1]!.wide = true
  moveWidget(saved.items, 'traffic', 0)
  assert.deepEqual(saved.items[0], { id: 'traffic', wide: true })
  moveWidget(saved.items, 'traffic', 2)
  assert.equal(saved.items[2]!.id, 'traffic')
  const json = JSON.stringify(saved)
  for (const index of [-1, saved.items.length]) moveWidget(saved.items, 'sip', index)
  moveWidget(saved.items, 'destinations', 0)
  assert.equal(JSON.stringify(saved), json)
  assert.deepEqual(readDashboard(json), saved)
  assert.deepEqual(readDashboard(JSON.stringify({ ...saved, items: [] })).items, [])
  for (const invalid of [{ items: [saved.items[0], saved.items[0]] }, { items: [{ id: 'x', wide: true }] },
    { refresh: 2 }, { period: { hours: 2 } }, { metric: 'x' }, { number: '100' }])
    assert.deepEqual(readDashboard(JSON.stringify({ ...saved, ...invalid })), defaultDashboard())
  for (const raw of [null, '{}', 'x'.repeat(5000), '{invalid'])
    assert.deepEqual(readDashboard(raw), defaultDashboard())
})

test('dashboard uses half-open UTC periods, moving only relative ranges and limiting custom dates', () => {
  assert.deepEqual(dashboardWindow({ hours: 24 }, Date.parse(range.to) - 25), range)
  assert.deepEqual(dashboardWindow(range, Date.parse(range.to) + 60000), range)
  assert.equal(dashboardRange.safeParse(range).success, true)
  assert.equal(dashboardRange.safeParse({ ...range, to: range.from }).success, false)
  assert.equal(dashboardRange.safeParse({ ...range, to: '2027-01-17T00:00:01Z' }).success, false)
  assert.equal(dashboardRange.safeParse({ ...range, step: 60 }).success, false)
})

test('dashboard combines SIP, talk time, empty slots, directional quality and top addresses without exposing call keys', async () => {
  const streams = Array.from({ length: 11 }, (_, i) => ({
    calldate: '2026-12-17 00:01:00', ID: 'caller-' + i, slot: 0, direction: 4, saddr: 3221225985 + i,
    daddr: 3221226000, Mos: 45, Loss: 0, Jitter: 2,
  }))
  const data = dashboardData(range, await aggregateReportRows(range, {bins: [
    { bucket: 486, code: 486, talk: null, pdd: null, weight: 1 },
    { bucket: 200, code: 200, talk: 30, pdd: 0, weight: 11 },
  ], traffic: [{ slot: 0, calls: 12, answered: 11, acd: 30, pdd: 0 }],
  streams: await aggregates('dashboard', [...streams, streams[10]!, { ...streams[0]!, direction: 8, saddr: 0, Mos: null, Loss: 375 }]) }))!
  assert.equal(data.total.calls, 12)
  assert.equal(data.total.talk95, 30)
  assert.equal(data.total.minutes, 5.5)
  assert.deepEqual(data.sip, [{ value: '200', calls: 11 }, { value: '486', calls: 1 }])
  assert.equal(data.points.length, 24)
  assert.equal(data.points[0]?.pdd, 0)
  assert.equal(data.points[1]?.pdd, null)
  assert.equal(data.sources.length, 10)
  assert.deepEqual(data.sources[0], { side: 'rtpA', ip: '192.0.2.11', calls: 1, streams: 2, Mos: 4.5 })
  assert.equal(data.destinations[0]!.calls, 11)
  assert.equal(data.sides[1]!.Mos, null)
  assert.equal(data.sides[1]!.Loss, 0.375)
  assert.doesNotMatch(JSON.stringify(data), /caller-|calldate/)
  assert.equal(dashboardData(range, await aggregateReportRows(range,{bins:[],traffic:[],streams:[]}))!.total.calls, 0)
  const large = await aggregateReportRows(range,{bins:[],traffic:[],streams:await aggregates('dashboard', Array(100001).fill(streams[0]))})
  assert.equal(dashboardData(range, large)?.sides[0]?.streams,100001)
})
