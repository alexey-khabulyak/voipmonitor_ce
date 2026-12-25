import assert from 'node:assert/strict'
import test from 'node:test'
import { axisMaximum, chartLines, chartPaths, comparisonGroups, seriesConfig, seriesLabel, type ChartSeries } from '../app/lib/chart-series.ts'
import { groupKey } from '../shared/cdrCharts.ts'
import { translate } from '../shared/i18n.ts'
import { chartMetric, defaultChartView } from '../app/lib/chart-preferences.ts'
import { chartTemplates, type ChartTemplate } from '../app/lib/chart-templates.ts'

const points = [
  { calls: 125, answered: 100, asr: 80, acd: 61, pdd: 0.21,
    rtpA: { streams: 110, Mos: 4.3, Loss: 0, Jitter: 0.3 },
    rtpB: { streams: 102, Mos: 3.9, Loss: 0.05, Jitter: 2 } },
  { calls: 0, answered: 0, asr: null, acd: null, pdd: null,
    rtpA: { streams: 0, Mos: null, Loss: null, Jitter: null },
    rtpB: { streams: 0, Mos: null, Loss: null, Jitter: null } },
]
const rows: ChartSeries[] = [{ metric: 'calls', axis: 'left' }, { metric: 'Mos', axis: 'right' }]
const view = { ...defaultChartView }

test('provider lines reuse groups across metrics without sharing identities or falling back to common values', () => {
  const id = '84d33e32-126c-46c5-a738-4dca7a093113'
  const a = { sourceGroup: id }, b = { destinationGroup: id }
  const series: ChartSeries[] = [
    { ...rows[0]!, groups: a }, { ...rows[0]!, groups: b }, { ...rows[1]!, groups: a },
    { metric: 486, axis: 'left', groups: a }, { metric: 486, axis: 'left', groups: b },
  ]
  assert.deepEqual(comparisonGroups(series), [a, b])
  assert.equal(comparisonGroups(rows), undefined)
  assert.equal(seriesConfig.safeParse([...series, series[0]]).success, false)
  const lines = chartLines(seriesConfig.parse(series), view, points, {
    [groupKey(a)]: [{ ...points[0]!, calls: 10, responses: { 486: 1 } }, points[1]!],
    [groupKey(b)]: [{ ...points[0]!, calls: 20 }, points[1]!],
  })
  assert.equal(new Set(lines.map(l => l.id)).size, 6)
  assert.equal(new Set(lines.map(l => l.colour)).size, 6)
  assert.deepEqual(lines.map(l => l.values), [[10, 0], [20, 0], [4.3, null], [3.9, null], [1, 0], [0, 0]])
  assert.deepEqual(chartLines(series, view, points)[0]!.values, [])
  let raw: string | null = null
  const open = (masked = false) => chartTemplates('owner', masked, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const item: ChartTemplate = { name: 'Carriers', view, filters: { period: { hours: 1 }, number: '', sip: 'all' }, series }
  open().save(item)
  assert.deepEqual(open().read().items, [item])
  assert.deepEqual(open(true).read().items, [])
  assert.equal(typeof open(true).save(item), 'string')
})

test('all metrics retain their single chart samples, directions and gaps on a shared timeline', () => {
  const all = chartMetric.options.map(metric => ({ metric, axis: 'left' as const }))
  const lines = chartLines(all, view, points)
  assert.equal(lines.length, 24)
  assert.ok(lines.some(line => line.id === 'peak'))
  assert.ok(!lines.some(line => line.id === 'license'))
  assert.equal(new Set(lines.map(line => line.colour)).size, lines.length)
  for (const row of all) {
    for (const single of chartLines([row], view, points)) {
      assert.deepEqual(lines.find(line => line.id === single.id)?.values, single.values)
    }
  }
  assert.deepEqual(lines.find(line => line.id === 'Loss-rtpA')?.values, [0, null])
  assert.deepEqual(lines.find(line => line.id === 'answered')?.values, [100, 0])
  assert.deepEqual(lines.find(line => line.id === 'asr')?.values, [80, null])
  assert.deepEqual(chartLines(rows, { ...view, rtpA: false }, points).map(line => line.id), ['calls', 'Mos-rtpB'])
})

test('codec counts include payload zero and gaps without colliding with SIP codes', () => {
  const codec = seriesConfig.parse([{ metric: 'codec:0', axis: 'left', type: 'bar' }])
  const data = [{ ...points[0]!, codecs: { 0: 7 } }, points[1]!]
  assert.deepEqual(chartLines(codec, view, data)[0]!.values, [7, 0])
  assert.equal(seriesConfig.safeParse([{ metric: 'codec:-1', axis: 'left', type: 'bar' }]).success, false)
})

test('SIP series count individual codes with distinct IDs, axes and zeroes for absent codes', () => {
  const series: ChartSeries[] = [
    { metric: 486, axis: 'left', names: { value: 'Busy' } },
    { metric: 503, axis: 'right', type: 'line', colours: { value: '#008888' } },
    rows[0]!,
  ]
  const lines = chartLines(series, view, [{ ...points[0]!, responses: { 486: 4, 503: 12 } }, points[1]!])
  assert.deepEqual(lines.map(line => line.id), ['sip-486', 'sip-503', 'calls'])
  assert.deepEqual(lines.map(line => line.values), [[4, 0], [12, 0], [125, 0]])
  assert.equal(axisMaximum(lines, 'right'), 15)
  assert.equal(lines[1]!.colour, '#008888')
  assert.deepEqual(lines.map(line => seriesLabel(line, key => translate('en', key)).label),
    ['Busy · SIP 486', 'SIP 503', 'Attempts'])
})

test('SIP response codes survive templates and only valid distinct codes are allowed', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const single: ChartTemplate = { name: 'SIP', view: { ...view, metric: 486 },
    filters: { period: { hours: 1 }, number: '', sip: '4' } }
  const mixed: ChartTemplate = { ...single, name: 'Comparison', series: [
    { metric: 486, axis: 'left' }, { metric: 503, axis: 'right', type: 'area' },
  ] }
  open().save(single)
  open().save(mixed)
  assert.deepEqual(open().read().items, [single, mixed])
  for (const metric of [99, 700, 486.2, '486', null, 486]) {
    assert.ok(!seriesConfig.safeParse([{ metric: 486, axis: 'left' }, { metric, axis: 'right' }]).success)
  }
  assert.ok(seriesConfig.safeParse([100, 699].map(metric => ({ metric, axis: 'left' }))).success)
  assert.ok(!seriesConfig.safeParse([{ metric: 200, axis: 'left', names: { rtpA: 'A' } }]).success)
})

test('legend names preserve series identity, units and direction across languages', () => {
  const en = (key: string) => translate('en', key)
  const ru = (key: string) => translate('ru', key)
  const named = chartLines([
    { ...rows[0]!, names: { value: 'Попытки' } },
    { ...rows[1]!, names: { rtpA: 'Office', rtpB: 'Office' } },
  ], view, points)
  assert.deepEqual(named.map(line => seriesLabel(line, en).label), ['Попытки', 'Office A → B', 'Office B → A'])
  assert.deepEqual(named.map(line => ({ ...line, name: undefined })), chartLines(rows, view, points))
  const jitter = { metric: 'Jitter', side: 'rtpB', name: 'HQ' } as const
  assert.equal(seriesLabel(jitter, en).label, 'HQ, ms B → A')
  assert.equal(seriesLabel(jitter, ru).label, 'HQ, мс B → A')
  assert.equal(seriesLabel({ ...jitter, name: undefined }, en).label, 'Jitter, ms B → A')
  assert.equal(seriesLabel({ metric: 'pdd', name: 'Delay' }, en).label, 'Delay, s')
  assert.equal(seriesLabel({ metric: 'Loss', name: 'HQ', side: 'rtpA' }, en).label, 'HQ, % A → B')
})

test('templates allow names on single metrics and either RTP direction, ignoring malformed entries', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const single: ChartTemplate = { name: 'Calls', view, filters: { period: { hours: 1 }, number: '', sip: 'all' },
    series: [{ ...rows[0]!, names: { value: 'X'.repeat(64) } }] }
  const mixed: ChartTemplate = { ...single, name: 'Both', series: [rows[0]!, { ...rows[1]!, names: { rtpB: 'HQ' } }] }
  open().save(single)
  open().save(mixed)
  assert.deepEqual(open().read().items, [single, mixed])
  for (const names of [{}, { value: ' ' }, { value: 'a\nb' }, { value: 'X'.repeat(65) },
    { value: 'OK', other: 'x' }, { rtpA: 'HQ' }, { value: 'OK', rtpB: 'B' }]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], names }]).success)
  }
  const wrong = { ...mixed, series: [rows[0], { ...rows[1], names: { value: 'HQ' } }] }
  raw = JSON.stringify([single, wrong])
  assert.deepEqual(open().read(), { items: [single], invalid: 1 })
})

test('only visible values affect each axis and an empty axis disappears', () => {
  const lines = chartLines(rows, view, points)
  assert.equal(axisMaximum(lines, 'left'), 150)
  assert.equal(axisMaximum(lines, 'right'), 5)
  assert.equal(axisMaximum(lines.slice(1), 'left'), undefined)
  assert.equal(axisMaximum([], 'right'), undefined)
  const mixed = chartLines(rows.map(row => ({ ...row, axis: 'left' })), view, points)
  assert.equal(axisMaximum(mixed, 'left'), 150)
  assert.equal(axisMaximum(mixed.slice(1), 'left'), 5)
  assert.equal(axisMaximum(chartLines([rows[0]!], view, points.slice(1)), 'left'), 1)
})

test('primary scales are independent and follow visible directions with actual samples', () => {
  const series: ChartSeries[] = [
    rows[0]!, { metric: 'Jitter', axis: 'left', primary: true },
    { metric: 'answered', axis: 'right' }, { ...rows[1]!, primary: true },
  ]
  const lines = chartLines(series, view, points)
  assert.equal(axisMaximum(lines, 'left'), 2)
  assert.equal(axisMaximum(lines, 'right'), 5)
  const onlyA = chartLines(series, { ...view, rtpB: false }, points)
  assert.ok(Math.abs(axisMaximum(onlyA, 'left')! - 0.3) < 1e-10)
  assert.equal(axisMaximum(lines.filter(line => !line.primary), 'left'), 150)
  assert.equal(axisMaximum(lines.filter(line => !line.primary), 'right'), 100)
  const empty = chartLines(series, view, [{ ...points[1]!, calls: 125, answered: 100 }])
  assert.equal(axisMaximum(empty, 'left'), 150)
  assert.equal(axisMaximum(empty, 'right'), 100)
  const zero = chartLines([rows[0]!, { metric: 'Loss', axis: 'left', primary: true }], { ...view, rtpB: false }, points)
  assert.equal(axisMaximum(zero, 'left'), 1)
  assert.deepEqual(zero[0]!.values, [125, 0])
})

test('comparison templates keep one primary per axis and reject inconsistent flags', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const series = rows.map(row => ({ ...row, primary: true }))
  const item: ChartTemplate = { name: 'Axes', view, filters: { period: { hours: 1 }, number: '', sip: 'all' }, series }
  open().save(item)
  assert.deepEqual(open().read().items, [item])
  assert.ok(!seriesConfig.safeParse(series.map(row => ({ ...row, axis: 'left' }))).success)
  assert.ok(!seriesConfig.safeParse([{ ...series[0], type: 'bar' }]).success)
  for (const primary of [1, 'true', null]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], primary }, rows[1]]).success)
  }
})

test('colour overrides affect only the chosen series and keep the original samples and scales', () => {
  const mixed: ChartSeries[] = [
    { metric: 'calls', axis: 'left', colours: { value: '#ee0077' } },
    { metric: 'Mos', axis: 'right', type: 'line', colours: { rtpA: '#0011ff' } },
  ]
  const original = chartLines(rows, view, points)
  const lines = chartLines(mixed, view, points)
  assert.deepEqual(lines.map(line => line.colour), ['#ee0077', '#0011ff', original[2]!.colour])
  assert.deepEqual(lines.map(line => line.values), original.map(line => line.values))
  for (const axis of ['left', 'right'] as const) assert.equal(axisMaximum(lines, axis), axisMaximum(original, axis))
  assert.equal(chartLines(mixed.slice(0, 1), view, points)[0]!.colour, '#ee0077')
  assert.equal(chartLines(mixed, { ...view, rtpB: false }, points)[1]!.colour, '#0011ff')
  assert.equal(chartLines(mixed, { ...view, rtpA: false }, points)[1]!.colour, original[2]!.colour)
})

test('chart templates store independent directions and reject invalid or misplaced colours', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const single: ChartTemplate = { name: 'Calls', view, filters: { period: { hours: 1 }, number: '', sip: 'all' },
    series: [{ metric: 'calls', axis: 'left', colours: { value: '#000000' } }] }
  const mixed: ChartTemplate = { ...single, name: 'Both', series: [rows[0]!,
    { metric: 'Mos', type: 'area', axis: 'right', colours: { rtpA: '#FFFFFF', rtpB: '#00aa55' } }] }
  open().save(single)
  open().save(mixed)
  assert.deepEqual(open().read().items, [single, mixed])
  for (const value of ['#abc', '#12345678', '#fffffg', 'red', 'url(#x)', ' #112233', null, 0]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], colours: { value } }]).success)
  }
  for (const colours of [{}, { rtpA: '#abc123' }, { value: '#abcdef', other: '#aabbcc' }]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], colours }]).success)
  }
  const wrong = { ...mixed, series: [rows[0], { ...rows[1], colours: { value: '#abcdef' } }] }
  raw = JSON.stringify([single, wrong])
  assert.deepEqual(open().read(), { items: [single], invalid: 1 })
})

test('single and multi-series templates coexist without serializing the legend or accepting unknown settings', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const original: ChartTemplate = { name: 'Calls', view, filters: { period: { hours: 24 }, number: '', sip: 'all' } }
  const multi = { ...original, name: 'Calls and MOS', series: rows }
  open().save(original)
  open().save(multi)
  assert.deepEqual(open().read().items, [original, multi])
  assert.equal(typeof open().save({ ...multi, name: 'Mismatch', view: { ...view, metric: 'Loss' } }), 'string')
  for (const series of [[], rows.slice(0, 1), [...rows, ...rows], [...rows, { metric: 'bad', axis: 'left' }],
    [...rows, { metric: 'acd', axis: 'top' }], [...rows, { metric: 'acd', axis: 'left', hidden: true }]]) {
    assert.equal(seriesConfig.safeParse(series).success, false)
  }
  raw = JSON.stringify([original, { ...multi, series: [null, null] }])
  assert.deepEqual(open().read(), { items: [original], invalid: 1 })
})

test('line and area paths follow interval centres and split at gaps without losing isolated values or zeroes', () => {
  const paths = chartPaths([null, 0, 5, null, 2, null, 4, 1, null], 5)
  assert.equal(paths.stroke, 'M1.5 100L2.5 0M6.5 20L7.5 80')
  assert.equal(paths.fill, 'M1.5 100L2.5 0V100H1.5ZM6.5 20L7.5 80V100H6.5Z')
  assert.equal(paths.dots, 'M4.5 60h0')
  assert.deepEqual(chartPaths([null, null], 1), { stroke: '', fill: '', dots: '' })
  assert.deepEqual(chartPaths([0], 1), { stroke: '', fill: '', dots: 'M0.5 100h0' })
  assert.equal(chartPaths([0, 5], 10).stroke, 'M0.5 100L1.5 50')
})

test('markers use the axis scale, include zeros once, and never fill gaps or alter curves', () => {
  const values = [null, 0, 5, null, 2, null, 4, 1, null]
  const plain = chartPaths(values, 5)
  const marked = chartPaths(values, 5, { markers: true })
  assert.equal(marked.stroke, plain.stroke)
  assert.equal(marked.fill, plain.fill)
  assert.equal(marked.dots, 'M1.5 100h0M2.5 0h0M4.5 60h0M6.5 20h0M7.5 80h0')
  assert.equal(chartPaths([0, null, 5], 10, { markers: true }).dots, 'M0.5 100h0M2.5 50h0')
  assert.equal(chartPaths([null, null], 5, { markers: true }).dots, '')
  assert.equal(chartPaths([4], 5, { markers: true }).dots, chartPaths([4], 5).dots)
})

test('smooth curves keep the original points, stay within adjacent values and join with a common tangent', () => {
  const samples = [0, 0.1, 84, 99.95, 100, 34, 34, 35, 0, 15, 5]
  const plain = chartPaths(samples, 100, { markers: true })
  const smooth = chartPaths(samples, 100, { markers: true, smooth: true })
  assert.equal(smooth.dots, plain.dots)
  assert.equal(smooth.fill, smooth.stroke + 'V100H0.5Z')
  const [start, ...segments] = smooth.stroke.split('C')
  assert.equal(start, 'M0.5 100')
  assert.equal(segments.length, samples.length - 1)
  let previousTangent: number | undefined
  for (const [i, segment] of segments.entries()) {
    const [x1, y1, x2, y2, x, y] = segment.split(' ').map(Number)
    const from = 100 - samples[i]! / 100 * 100
    assert.equal(x, i + 1.5)
    assert.equal(y, 100 - samples[i + 1]! / 100 * 100)
    assert.ok(i + 0.5 < x1! && x1! < x2! && x2! < x!)
    for (const control of [y1!, y2!]) {
      assert.ok(control >= Math.min(from, y!) && control <= Math.max(from, y!))
    }
    if (previousTangent != null) assert.ok(Math.abs(y1! - from - previousTangent) < 1e-10)
    previousTangent = y! - y2!
  }
})

test('smoothing never spans missing intervals or changes short runs and isolated markers', () => {
  const options = { smooth: true, markers: true }
  const short = [null, 0, null, 2, 4, null]
  assert.deepEqual(chartPaths(short, 5, options), chartPaths(short, 5, { markers: true }))
  const sample = [0, 5, 0, null, 1, null, 3, 2, 4]
  const result = chartPaths(sample, 5, options)
  assert.equal(result.dots, chartPaths(sample, 5, { markers: true }).dots)
  assert.equal(result.stroke.split('C').length - 1, 4)
  assert.equal(result.stroke.split('M').length - 1, 2)
  assert.ok(result.fill.includes('V100H0.5ZM6.5 40C'))
  assert.ok(result.fill.endsWith('V100H6.5Z'))
  assert.equal(chartPaths(sample, 5, { smooth: true }).dots, 'M4.5 80h0')
})

test('fill shades only the selected lines, preserving their samples, colours and axes', () => {
  const plain: ChartSeries[] = [
    { ...rows[0]!, type: 'line' },
    { ...rows[1]!, type: 'line', markers: true, smooth: true, colours: { rtpA: '#003366', rtpB: '#cc4422' } },
    { metric: 'answered', axis: 'left', type: 'area' },
  ]
  const mixed = plain.map(row => row.metric === 'Mos' ? { ...row, fill: true } : row)
  const original = chartLines(plain, view, points)
  const lines = chartLines(mixed, view, points)
  assert.deepEqual(original.map(line => line.filled), [false, false, false, true])
  assert.deepEqual(lines, original.map(line => line.metric === 'Mos' ? { ...line, filled: true } : line))
  assert.deepEqual(chartLines(mixed, { ...view, rtpB: false }, points), lines.filter(line => line.side !== 'rtpB'))
  assert.equal(axisMaximum(lines, 'left'), axisMaximum(original, 'left'))
  assert.equal(axisMaximum(lines, 'right'), axisMaximum(original, 'right'))
})

test('line fill round-trips in templates and rejects misplaced or malformed values', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const single: ChartTemplate = { name: 'Fill', view, filters: { period: { hours: 1 }, number: '', sip: 'all' },
    series: [{ ...rows[0]!, type: 'line', fill: true }] }
  const mixed: ChartTemplate = { ...single, name: 'Mixed', series: [
    { ...rows[0]!, type: 'line', fill: false },
    { ...rows[1]!, type: 'line', fill: true, smooth: true },
  ] }
  open().save(single)
  open().save(mixed)
  assert.deepEqual(open().read().items, [single, mixed])
  for (const fill of [1, 'true', [], null]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], type: 'line', fill }]).success)
  }
  for (const type of [undefined, 'bar', 'area']) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], type, fill: true }, rows[1]]).success)
  }
})

test('smooth is local to the configured series, follows RTP directions and round-trips through templates', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const single: ChartTemplate = { name: 'Curve', view, filters: { period: { hours: 1 }, number: '', sip: 'all' },
    series: [{ metric: 'calls', axis: 'left', type: 'line', smooth: true }] }
  const mixed: ChartTemplate = { ...single, name: 'Mixed', series: [
    { ...rows[0]!, type: 'line' },
    { ...rows[1]!, type: 'area', smooth: true, markers: true },
  ] }
  open().save(single)
  open().save(mixed)
  const { items } = open().read()
  assert.deepEqual(items, [single, mixed])
  const lines = chartLines(items[1]!.series!, view, points)
  assert.deepEqual(lines.map(line => line.smooth), [false, true, true])
  assert.deepEqual(lines.map(line => line.values), chartLines(rows, view, points).map(line => line.values))
  for (const smooth of [1, 'true', [], null]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], type: 'line', smooth }]).success)
  }
  for (const type of [undefined, 'bar']) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], type, smooth: true }, rows[1]]).success)
  }
})

test('marker settings survive templates independently and follow visible RTP directions', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const old: ChartTemplate = { name: 'Old', view, filters: { period: { hours: 24 }, number: '', sip: 'all' }, series: rows }
  const single: ChartTemplate = { ...old, name: 'Bars', series: [{ ...rows[0]!, markers: true }] }
  const mixed: ChartTemplate = { ...old, name: 'Mixed', series: [
    { ...rows[0]!, type: 'area', markers: false },
    { ...rows[1]!, type: 'line', markers: true, colours: { rtpA: '#113355' } },
  ] }
  for (const item of [old, single, mixed]) open().save(item)
  const { items } = open().read()
  assert.deepEqual(items, [old, single, mixed])
  const markers = items.map(item => chartLines(item.series!, view, points).map(line => line.markers))
  assert.deepEqual(markers, [[false, false, false], [true], [false, true, true]])
  const visible = chartLines(mixed.series!, { ...view, rtpB: false }, points)
  assert.deepEqual(visible.map(line => line.markers), [false, true])
  assert.equal(visible[1]!.colour, '#113355')
  for (const invalid of ['true', 1, null, {}, []]) {
    assert.ok(!seriesConfig.safeParse([{ ...rows[0], markers: invalid }, rows[1]]).success)
  }
})

test('types round-trip independently in templates, default to bars and propagate to both RTP directions', () => {
  let raw: string | null = null
  const open = () => chartTemplates('owner', false, () => ({
    getItem: () => raw, setItem: (_, value) => { raw = value },
  }))
  const old: ChartTemplate = { name: 'Old', view, filters: { period: { hours: 24 }, number: '', sip: 'all' }, series: rows }
  const single: ChartTemplate = { ...old, name: 'Single', series: [{ metric: 'calls', axis: 'left', type: 'line' }] }
  const mixed: ChartTemplate = { ...old, name: 'Mixed', series: [
    { metric: 'calls', axis: 'left', type: 'area' }, { metric: 'Mos', axis: 'right', type: 'line' },
    { metric: 'answered', axis: 'left', type: 'bar' },
  ] }
  for (const item of [old, single, mixed]) open().save(item)
  const { items } = open().read()
  assert.deepEqual(items, [old, single, mixed])
  const types = items.map(item => chartLines(item.series!, item.view, points).map(line => line.type))
  assert.deepEqual(types, [['bar', 'bar', 'bar'], ['line'], ['area', 'line', 'line', 'bar']])
  for (const type of ['pie', 'LINE', '', null, {}, 1]) {
    assert.equal(seriesConfig.safeParse([{ ...rows[0], type }, rows[1]]).success, false)
  }
  assert.equal(seriesConfig.safeParse([{ metric: 'calls', axis: 'right', type: 'line' }]).success, false)
})
