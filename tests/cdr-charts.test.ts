import test from 'node:test'
import { apiRights } from '../server/utils/permission-policy.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { callFilters } from '../server/utils/filters.ts'
import { chartReport, chartSipResponses, chartStreams, comparisonPoints, seriesStreams, timelineQuery } from '../server/utils/cdr-charts.ts'
import { journalSelection, cdrChartRequest, chartRequest, chartStep, qualityKeys, qualityRanges, rangeConditions } from '../shared/cdrCharts.ts'
import { resolveDirectories } from '../server/utils/directories.ts'
import { maskedFiltersAllowed } from '../shared/cdrMask.ts'
import { defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'
import { rtpSides } from '../shared/rtp.ts'

test('journal plots require both journal and chart access', () => {
  assert.deepEqual(apiRights('/api/calls/chart-panel', 'POST', {}), ['calls', 'charts'])
  assert.equal(apiRights('/api/calls/chart-panel', 'GET', {}), null)
})

const filters = { from: '2026-12-17T23:59:30Z', to: '2026-12-18T00:01:35Z', number: '42', sip: 'all' }
const start = Date.parse(filters.from), end = Date.parse(filters.to)
const sourceGroup = '84d33e32-126c-46c5-a738-4dca7a093113'
const destinationGroup = '646b51e0-c03d-40c3-85f4-4a75d754140f'
const directory = () => ({ revision: 1, rows: [
  { id: sourceGroup, kind: 'ip' as const, name: 'Source', entries: ['192.0.2.0/24', '192.0.2.1'] },
  { id: destinationGroup, kind: 'ip' as const, name: 'Destination', entries: ['198.51.100.1'] },
] })

test('chart groups require directory access and valid references and survive CDR links', () => {
  const request = cdrChartRequest.parse({ ...filters, sourceGroup, destinationGroup })
  const { step, ...applied } = request
  assert.equal(step, 0)
  assert.equal(chartRequest.safeParse(request).success, false)
  assert.equal(cdrChartRequest.safeParse({ ...request, sourceGroup: '192.0.2.0/24' }).success, false)
  assert.equal(cdrChartRequest.safeParse({ ...request, to: filters.from }).success, false)
  assert.equal(cdrChartRequest.safeParse({ ...request, callerGroup: sourceGroup }).success, false)
  assert.equal(maskedFiltersAllowed({ ...applied, number: '' }), false)
  assert.throws(() => resolveDirectories([applied], ['charts'], directory), { statusCode: 403 })
  assert.throws(() => resolveDirectories([applied], ['directories'], () => ({ revision: 2, rows: [] })), { statusCode: 409 })
  const link = viewFragment({ ...defaultQuery, hours: undefined, ...applied, rtpASrcIp: '192.0.2.9' }, [])
  const journal = parseJournalLink(link)!.query
  assert.equal(journal.sourceGroup, sourceGroup)
  assert.equal(journal.destinationGroup, destinationGroup)
  assert.equal(journal.rtpASrcIp, '192.0.2.9')
})

test('chart search preserves raw units and rejects sensitive and unknown fields', () => {
  const advanced = { durationMin: '10', rtpAMosMin: '3.5' }
  const input = cdrChartRequest.parse({ ...filters, advanced })
  assert.deepEqual(input.advanced, advanced)
  assert.equal(callFilters.parse(journalSelection({ ...filters, advanced: input.advanced })).rtpAMosMin, 35)
  for (const bad of [{ dtmfSequence: '1' }, { durationMax: '2', durationMin: '3' }, { sourceGroup }, { raw: '1' }])
    assert.equal(cdrChartRequest.safeParse({ ...filters, advanced: bad }).success, false)
})

test('provider comparisons accept only distinct directory pairs within the series limit', () => {
  assert.equal(cdrChartRequest.parse({ ...filters, overlap: true }).overlap, true)
  assert.equal(chartRequest.safeParse({ ...filters, overlap: true }).success, false)
  const routes = [{ headerRule: 'X-Route:%' }, { headerRule: 'X-Route:ATT' }]
  assert.deepEqual(cdrChartRequest.parse({ ...filters, comparisons: routes }).comparisons, routes)
  assert.equal(cdrChartRequest.safeParse({ ...filters, comparisons: [{ headerRule: 'X-Token:%' }] }).success, false)
  const pairs = [{ sourceGroup }, { destinationGroup }, { sourceGroup, destinationGroup }]
  assert.deepEqual(cdrChartRequest.parse({ ...filters, comparisons: pairs }).comparisons, pairs)
  assert.equal(chartRequest.safeParse({ ...filters, comparisons: pairs }).success, false)
  for (const comparisons of [[], [{}], [null], [{ sourceGroup: '127.0.0.1' }], [{ sourceGroup, number: '1' }],
    [pairs[0], pairs[0]], Array.from({ length: 10 }, (_, i) => ({ sourceGroup: sourceGroup.slice(0, -1) + i }))])
    assert.equal(cdrChartRequest.safeParse({ ...filters, comparisons }).success, false)
})

test('chart input limits, automatic granularity and exact bounds in journal links', () => {
  assert.equal(chartStep(filters.from, filters.to, 0), 60)
  assert.equal(chartStep(filters.from, '2026-12-18T23:59:30Z', 0), 3600)
  assert.equal(chartStep(filters.from, filters.to, 900), 900)
  assert.ok(chartRequest.safeParse(filters).success)
  for (const patch of [{ step: 7 }, { from: filters.to }, { to: '2027-01-19T00:00:00Z' },
    { step: 60, to: '2026-12-18T03:00:00Z' }, { number: '%' }, { sip: '9' }, { extra: 'x' }])
    assert.equal(chartRequest.safeParse({ ...filters, ...patch }).success, false)
  for (const key of qualityKeys) {
    const bins = qualityRanges(key)
    for (const [index, bin] of bins.entries()) {
      if (index) assert.equal(bins[index - 1]!.end + 1, bin.start)
      for (const side of rtpSides) {
        const terms = rangeConditions(side, key, index)
        const journal = parseJournalLink(viewFragment({ ...defaultQuery, hours: undefined, ...filters, ...terms }, []))
        assert.ok(journal)
        const params = callFilters.parse(journal.query)
        assert.equal(params[`${side}${key}Min`], bin.start)
        assert.equal(params[`${side}${key}Max`], bin.end)
      }
    }
  }
})

test('chart counts include empty and partial intervals, RTP streams and distinct calls match drill-down', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  sqlite.function('timestampdiff', (_unit, from, date) =>
    (Date.parse(String(date).replace(' ', 'T') + 'Z') - Date.parse(String(from).replace(' ', 'T') + 'Z')) / 1000)
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT,calldate TEXT,caller TEXT,called TEXT,connect_duration,progress_time,
      a_mos_min_mult10,b_mos_min_mult10,a_ua_id,b_ua_id,lastSIPresponse_id);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 23:59:30','142',NULL,0,0,45,38,NULL,NULL,NULL),
      ('2','2026-12-18 00:00:29',NULL,'42',10,2,255,NULL,NULL,NULL,NULL),
      ('3','2026-12-18 00:01:30','42',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
      ('4','2026-12-18 00:01:35','42',NULL,1,NULL,NULL,NULL,NULL,NULL,NULL),
      ('5','2026-12-18 00:00:30','0','0',1,NULL,NULL,NULL,NULL,NULL,NULL);
    ALTER TABLE cdr ADD COLUMN lastSIPresponseNum INTEGER;
    ALTER TABLE cdr ADD COLUMN a_delay_avg_mult100 INTEGER;
    ALTER TABLE cdr ADD COLUMN b_delay_avg_mult100 INTEGER;
    UPDATE cdr SET a_delay_avg_mult100 = 200, b_delay_avg_mult100 = 0 WHERE ID='1';
    ALTER TABLE cdr ADD COLUMN a_rtcp_avgrtd_mult10 INTEGER;
    ALTER TABLE cdr ADD COLUMN b_rtcp_avgrtd_mult10 INTEGER;
    ALTER TABLE cdr ADD COLUMN a_rtcp_avgjitter_mult10 INTEGER;
    ALTER TABLE cdr ADD COLUMN b_rtcp_avgjitter_mult10 INTEGER;
    UPDATE cdr SET a_rtcp_avgrtd_mult10 = 20, b_rtcp_avgrtd_mult10 = 0, a_rtcp_avgjitter_mult10 = 20, b_rtcp_avgjitter_mult10 = 0 WHERE ID='1';
    ALTER TABLE cdr ADD COLUMN sipcallerip INTEGER;
    ALTER TABLE cdr ADD COLUMN sipcalledip INTEGER;
    UPDATE cdr SET sipcallerip = CASE ID WHEN '3' THEN 3325256705 ELSE 3221225985 END,
      sipcalledip = CASE ID WHEN '1' THEN 3325256705 WHEN '3' THEN 3221225985 ELSE NULL END;
    UPDATE cdr SET lastSIPresponseNum = CASE ID WHEN '1' THEN 200 WHEN '2' THEN 200 WHEN '3' THEN 486 ELSE 503 END;
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER);
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT);
    CREATE TABLE cdr_rtp(cdr_ID TEXT,calldate TEXT,flags,received,saddr,daddr,
      packet_loss_perc_mult1000,avgjitter_mult10,mos_f1_mult10,mos_f2_mult10,mos_adapt_mult10);
    INSERT INTO cdr_rtp VALUES
      ('1','2026-12-17 23:59:30',22,100,3221225985,3221225986,0,1,NULL,NULL,NULL),
      ('1','2026-12-17 23:59:30',4,200,3221225985,3221225986,1000,9,30,NULL,31),
      ('1','2026-12-17 23:59:30',10,1,3221225986,3221225985,375,0,NULL,NULL,NULL),
      ('1','2026-12-17 23:59:30',NULL,1,0,0,0,0,NULL,NULL,NULL),
      ('2','2026-12-18 00:00:29',6,10,3221225985,NULL,NULL,NULL,NULL,NULL,NULL),
      ('2','2026-12-18 00:00:29',10,0,0,0,0,0,NULL,NULL,NULL),
      ('3','2026-12-18 00:01:31',10,100,0,0,0,0,NULL,NULL,NULL);
    ALTER TABLE cdr ADD COLUMN duration INTEGER DEFAULT 30;
    ALTER TABLE cdr ADD COLUMN id_sensor INTEGER DEFAULT 1;
    ALTER TABLE cdr_rtp ADD COLUMN duration INTEGER DEFAULT 0;
    ALTER TABLE cdr_rtp ADD COLUMN id_sensor INTEGER DEFAULT 2;
  `)
  try {
    const calls = (extra = {}) => filteredCalls(db, callFilters.parse({ ...filters, ...extra }), end)
    function execute<T>({ sql, parameters }: { sql: string, parameters: readonly unknown[] }) {
      return sqlite.prepare(sql.replace('timestampdiff(second,', "timestampdiff('second',"))
        .all(...parameters as (string|number)[]) as T[]
    }
    const result = (await chartReport(start, end, 60, execute(timelineQuery(calls(), start, 60).compile()),
      execute(chartStreams(calls(), start, 60).compile()), execute(chartSipResponses(calls(), start, 60).compile())))!
    // Two CDRs with multiple RTP streams, a gap and one CDR in the partial interval.
    assert.deepEqual(result.points.map(p => p.responses), [{ 200: 2 }, {}, { 486: 1 }])
    const combined = calls({ durationMin: '10', durationMax: '60', rtpA: 'present', sensorId: '1' })
    const selected = execute<{breakdown:string,streams:number}>(chartStreams(combined, start, 60).compile())
    assert.equal(selected.filter(r => r.breakdown === 'total').reduce((n,r) => n+r.streams,0), 5)
    const restricted = filteredCalls(db, callFilters.parse(filters), end, undefined, [
      { numbers: '142', sensors: '', ips: '', combine: 'all', proxy: false, numberMask: 'hidden' },
    ])
    function responses(query: ReturnType<typeof calls>) {
      return execute<object>(chartSipResponses(query, start, 60).compile()).map(row => ({ ...row }))
    }
    assert.deepEqual(responses(restricted), [{ slot: 0, code: 200, calls: 1 }])
    assert.deepEqual(responses(calls({ sip: '4' })), [{ slot: 2, code: 486, calls: 1 }])
    assert.deepEqual(responses(calls({ sip: '5' })), [])
    assert.deepEqual(responses(calls({ number: '', sip: '5' })), [{ slot: 1, code: 503, calls: 1 }])
    async function byGroup(groups: { sourceGroup?: string, destinationGroup?: string }, numbers = '') {
      const request = callFilters.parse({ ...filters, ...groups })
      const directories = resolveDirectories([request], ['directories'], directory)
      const query = filteredCalls(db, { ...request, directories }, end, undefined,
        [{ numbers, sensors: '', ips: '', combine: 'all', proxy: false }])
      return (await chartReport(start, end, 60, execute(timelineQuery(query, start, 60).compile()),
        execute(chartStreams(query, start, 60).compile()), execute(chartSipResponses(query, start, 60).compile())))!
    }
    assert.deepEqual((await byGroup({ sourceGroup })).points.map(p => p.calls), [2, 0, 0])
    assert.deepEqual((await byGroup({ destinationGroup: sourceGroup })).points.map(p => p.calls), [0, 0, 1])
    const both = await byGroup({ sourceGroup, destinationGroup })
    assert.deepEqual(both.points.map(p => p.calls), [1, 0, 0])
    assert.deepEqual(both.points[0]!.responses, { 200: 1 })
    assert.equal(both.all.rtpA.streams, 2)
    assert.equal(both.all.rtpB.streams, 1)
    assert.deepEqual((await byGroup({ sourceGroup, destinationGroup }, '42')).points.map(p => p.calls), [0, 0, 0])
    function compare(pair: { sourceGroup?: string, destinationGroup?: string }, numbers = '') {
      const request = callFilters.parse({ ...filters, sourceGroup })
      const directories = resolveDirectories([request, pair], ['directories'], directory)
      const query = filteredCalls(db, { ...request, directories }, end,
        [{ ...pair, from: filters.from, to: filters.to, number: '', sip: 'all' }],
        [{ numbers, sensors: '', ips: '', combine: 'all', proxy: false }])
      return comparisonPoints(start, end, 60, execute(timelineQuery(query, start, 60).compile()),
        execute(chartSipResponses(query, start, 60).compile()), execute(seriesStreams(query, start, 60).compile()))
    }
    const subset = compare({ destinationGroup })
    for (const [i, point] of subset.entries()) {
      const expected = both.points[i]!
      assert.deepEqual(point.responses, expected.responses)
      for (const key of ['calls', 'answered', 'asr', 'acd', 'pdd'] as const) assert.equal(point[key], expected[key])
      for (const side of rtpSides) for (const key of ['streams', ...qualityKeys] as const)
        assert.equal(point[side][key], expected[side][key])
    }
    assert.deepEqual(compare({ sourceGroup: destinationGroup }).map(p => p.calls), [0, 0, 0])
    assert.deepEqual(compare({ destinationGroup }, '42').map(p => p.calls), [0, 0, 0])
    assert.deepEqual(result.points.map(p => [p.calls, p.answered, p.asr, p.acd, p.pdd]),
      [[2,2,100,5,1], [0,0,null,null,null], [1,0,0,null,null]])
    assert.equal(result.points[0]!.rtpA.Delay, 2)
    assert.equal(result.points[0]!.rtpB.Delay, 0)
    assert.equal(subset[0]!.rtpA.Delay, 2)
    assert.equal(result.points[0]!.rtpA.Rtt, 2)
    assert.equal(result.points[0]!.rtpB.Rtt, 0)
    assert.equal(subset[0]!.rtpA.Rtt, 2)
    assert.equal(result.points[0]!.rtpA.RtcpJitter, 2)
    assert.equal(result.points[0]!.rtpB.RtcpJitter, 0)
    assert.equal(subset[0]!.rtpA.RtcpJitter, 2)
    assert.equal(result.points[2]!.to, end)
    assert.deepEqual(result.points.map(p => p.cps), [2 / 60, 0, 1 / 5])
    assert.equal(result.points[2]!.rtpA.Mos, null)
    const { rtpA, rtpB, unknown } = result.all
    assert.equal(unknown, 1)
    assert.equal(rtpA.streams, 3)
    assert.equal(rtpA.calls, 2)
    assert.equal(rtpB.calls, 1)
    assert.equal(rtpA.Mos, 3.75)
    assert.equal(rtpB.Mos, 3.8)
    assert.equal(rtpA.Loss, 0.5)
    assert.equal(rtpB.Loss, 0.375)
    assert.equal(rtpA.Jitter, 0.5)
    assert.equal(rtpB.Jitter, 0)
    assert.deepEqual(rtpA.bins.Jitter[0], { calls: 1, streams: 2 })
    for (const side of rtpSides) {
      for (const row of result.all[side].ips) {
        const extra = { [side + (row.source ? 'SrcIp' : 'DstIp')]: row.ip }
        assert.equal(execute(calls(extra).select('cdr.ID').compile()).length, row.calls)
      }
      for (const key of qualityKeys) {
        for (const [index, bin] of result.all[side].bins[key].entries()) {
          const extra = rangeConditions(side, key, index)
          assert.equal(execute(calls(extra).select('cdr.ID').compile()).length, bin.calls)
        }
      }
    }
    sqlite.exec(`DELETE FROM cdr_rtp;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100001)
      INSERT INTO cdr_rtp(cdr_ID,calldate,flags,received,saddr,daddr,packet_loss_perc_mult1000,avgjitter_mult10)
        SELECT '1','2026-12-17 23:59:30',6,1,1,2,0,1 FROM n`)
    const totals = execute<Awaited<ReturnType<ReturnType<typeof chartStreams>['execute']>>[number]>(chartStreams(calls(),start,60).compile())
    assert.equal(totals.length,6)
    const many = await chartReport(start,end,60,[],totals)
    assert.equal(many?.all.rtpA.streams,100001)
    assert.equal(many?.all.rtpA.calls,1)
  } finally { await db.destroy() }
})
