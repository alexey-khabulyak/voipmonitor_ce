import assert from 'node:assert/strict'
import test from 'node:test'
import { chartTemplates, type ChartTemplate } from '../app/lib/chart-templates.ts'
import { reportRange } from '../shared/cdrTemplates.ts'

const item: ChartTemplate = {
  name: 'Час MOS',
  filters: { period: { hours: 1 }, sip: '4', number: '001' },
  view: { metric: 'Mos', step: 60, rtpA: false, rtpB: true },
}
function fixture() {
  const data = new Map<string, string>()
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  }
  const open = (id = 'one', masked = false) => chartTemplates(id, masked, () => store)
  return { data, open }
}

test('named charts round-trip both period types and recalculate only relative dates', () => {
  const { open } = fixture()
  const period = { from: '2026-12-19T13:04:05Z', to: '2026-12-19T16:04:05Z' }
  const fixed = { ...item, name: 'Fixed', filters: { ...item.filters, period } }
  const tab = open()
  open().save({ ...item, name: ' Час MOS ' })
  assert.equal(typeof tab.save({ ...item, name: ' час mos ' }), 'string')
  assert.deepEqual(tab.save(fixed), [item, fixed])
  const { items, invalid } = open().read()
  assert.equal(invalid, 0)
  assert.deepEqual(items, [item, fixed])
  assert.deepEqual(reportRange(items[0]!.filters.period, Date.parse(period.to) - 1), {
    from: '2026-12-19T15:04:05Z', to: period.to,
  })
  assert.deepEqual(reportRange(items[1]!.filters.period, 0), period)
  assert.notDeepEqual(reportRange(items[0]!.filters.period, 0), period)
})

test('chart templates preserve IP group IDs and reject raw addresses and masked group filters', () => {
  const { open } = fixture()
  const sourceGroup = '84d33e32-126c-46c5-a738-4dca7a093113'
  const destinationGroup = '646b51e0-c03d-40c3-85f4-4a75d754140f'
  const grouped = { ...item, name: 'Carrier', filters: { ...item.filters, number: '', sourceGroup, destinationGroup } }
  open().save(item)
  open().save(grouped)
  assert.deepEqual(open().read().items, [item, grouped])
  assert.equal(typeof open('one', true).save(grouped), 'string')
  assert.equal(typeof open().save({ ...item, name: 'Raw', filters: { ...item.filters, sourceGroup: '192.0.2.1' } }), 'string')
})

test('templates isolate accounts, reject number filters under masking and require an identity', () => {
  const { open } = fixture()
  open().save(item)
  assert.deepEqual(open('two').read().items, [])
  const masked = open('one', true)
  assert.equal(typeof masked.save(item), 'string')
  assert.deepEqual(masked.read().items, [])
  const safe = { ...item, filters: { ...item.filters, number: '' } }
  assert.deepEqual(masked.save(safe), [safe])
  assert.deepEqual(open().read().items, [item])
  assert.throws(() => open('').save(item))
})

test('reject invalid names, unexpected fields, invalid periods, steps and hidden series', () => {
  const { open, data } = fixture()
  for (const patch of [
    { name: ' ' }, { name: 'x'.repeat(65) }, { name: 'a\nb' }, { results: [] },
    ...[{ metric: 'constructor' }, { step: 10 }, { rtpB: false }].map(view => ({ view: { ...item.view, ...view } })),
    ...[{ dtmfSequence: '1' }, { number: 'invalid' }, { sip: '7' }, { period: { hours: 24 } },
      { period: { hours: 3 } }, { period: { hours: 1, from: '2026-01-01T00:00:00Z' } },
      { period: { from: '2026-12-01T00:00:00Z', to: '2026-12-01T03:00:01Z' } },
    ].map(filters => ({ filters: { ...item.filters, ...filters } })),
  ]) assert.equal(typeof open().save({ ...item, ...patch } as ChartTemplate), 'string')
  assert.equal(data.size, 0)
})

test('read valid templates without overwriting damaged data or accepting injected filters', () => {
  const { open, data } = fixture()
  const masked = open('one', true)
  const safe = { ...item, filters: { ...item.filters, number: '' } }
  masked.save(safe)
  const key = [...data.keys()][0]!
  for (const raw of ['{', 'null', JSON.stringify([item, safe, safe])]) {
    data.set(key, raw)
    const result = masked.read()
    assert.ok(result.invalid)
    assert.deepEqual(result.items, raw.startsWith('[') ? [safe] : [])
    assert.equal(typeof masked.save({ ...safe, name: 'new' }), 'string')
    assert.equal(data.get(key), raw)
  }
})

test('old mixed templates keep their filters and surviving series', () => {
  const { data, open } = fixture()
  const series = [{ metric: 'license', axis: 'left' }, { metric: 'Mos', axis: 'right', primary: true }]
  data.set('voipmonitor.charts.templates.v1.one', JSON.stringify([
    { ...item, view: { ...item.view, metric: 'license' }, series },
  ]))
  assert.deepEqual(open().read(), { invalid: 0, items: [
    { ...item, series: [{ metric: 'Mos', axis: 'left', type: 'bar' }] },
  ] })
})
