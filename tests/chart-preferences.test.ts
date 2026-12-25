import test from 'node:test'
import assert from 'node:assert/strict'
import { chartPreferences, chartRequestStep, defaultChartView, metricNames, type ChartPreferences } from '../app/lib/chart-preferences.ts'
import { chartRequest, chartSteps } from '../shared/cdrCharts.ts'

function browser() {
  const values = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  })
  return { values, storage }
}
const view: ChartPreferences = { metric: 'Jitter', step: 300, rtpA: false, rtpB: true }

test('chart views are per account, omit filters, and reset independently', () => {
  const { storage, values } = browser()
  const a = chartPreferences('a', storage)
  const b = chartPreferences('b', storage)
  const mixed = { ...view, number: '5551234', sip: '4', from: 'private', to: 'private' }
  a.write(mixed)
  assert.deepEqual(JSON.parse([...values.values()][0]!), view)
  assert.deepEqual(chartPreferences('a', storage).read(), view)
  assert.deepEqual(b.read(), defaultChartView)
  b.write({ ...view, metric: 'Mos' })
  assert.equal(values.size, 2)
  a.write(defaultChartView)
  assert.equal(values.size, 1)
  assert.deepEqual(a.read(), defaultChartView)
  assert.equal(b.read().metric, 'Mos')
})

test('chart preferences only accept supported metrics, valid steps and at least one direction', () => {
  const { storage, values } = browser()
  const prefs = chartPreferences('a', storage)
  for (const metric of Object.keys(metricNames) as ChartPreferences['metric'][]) {
    for (const step of [0 as const, ...chartSteps]) {
      prefs.write({ ...view, metric, step })
      assert.deepEqual(prefs.read(), { ...view, metric, step })
    }
  }
  const key = [...values.keys()][0]!
  for (const raw of ['{','null','[]', ...[
    { metric: 'invented' }, { metric: '__proto__' }, { step: 20 }, { step: '300' },
    { rtpA: 1 }, { rtpB: false }, { number: '5551234' }, { rtpA: undefined },
  ].map(patch => JSON.stringify({ ...view, ...patch }))]) {
    values.set(key, raw)
    assert.deepEqual(prefs.read(), defaultChartView)
  }
  assert.throws(() => prefs.write({ ...view, rtpB: false }))
})

test('bootstrap sessions never share preferences and storage access failures are detectable', () => {
  const blocked = () => { throw new Error('denied') }
  for (const id of ['', undefined]) {
    const anonymous = chartPreferences(id, blocked)
    anonymous.write(view)
    assert.deepEqual(anonymous.read(), defaultChartView)
  }
  const account = chartPreferences('a', blocked)
  assert.throws(() => account.read(), /denied/)
  assert.throws(() => account.write(view), /denied/)
})

test('a saved step can temporarily use Auto, while an invalid explicit edit still fails validation', () => {
  const from = '2026-12-19T00:00:00Z'
  const exact = '2026-12-19T03:00:00Z'
  const over = '2026-12-19T03:00:01Z'
  assert.equal(chartRequestStep(from, exact, 60, 60), 60)
  assert.equal(chartRequestStep(from, over, 60, 60), 0)
  assert.equal(chartRequestStep(from, over, 0, 60), 0)
  assert.equal(chartRequestStep(from, over, 60, 0), 60)
  assert.ok(!chartRequest.safeParse({ from, to: over, step: chartRequestStep(from, over, 60, 0) }).success)
  for (const step of [60, 300]) {
    const to = '2026-12-20T00:00:00Z'
    assert.ok(chartRequest.safeParse({ from, to, step: chartRequestStep(from, to, step, step) }).success)
  }
})

test('retired preferences fall back to calls while keeping the step and RTP directions', () => {
  const { storage, values } = browser()
  values.set('voipmonitor.charts.v1.a', JSON.stringify({ ...view, metric: 'license' }))
  assert.deepEqual(chartPreferences('a', storage).read(), { ...view, metric: 'calls' })
})
