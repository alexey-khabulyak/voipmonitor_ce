import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { templateGroups } from '../shared/cdrTemplates.ts'
import { callFilters } from '../server/utils/filters.ts'

import { aggregateCalls, summaryResult } from '../server/utils/cdr-summary.ts'
import { cdrStatistics, statisticsQuery } from '../server/utils/cdr-statistics.ts'
import { dimensions, type Dimension, summaryValue } from '../shared/cdrSummary.ts'
import { defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'
import type { DirectoryGroup } from '../shared/directories.ts'
import { resolveDirectories } from '../server/utils/directories.ts'
import { ipNumber } from '../server/utils/rtp-query.ts'

test('summary drill-down survives links and template validation, blocks invalid values', () => {
  const values = { summaryCodec: '0', summaryIpA: 'missing', summaryGroupB: 'other', summarySip: '486' }
  const query = { ...defaultQuery, ...values }
  assert.deepEqual(parseJournalLink(viewFragment(query, []))?.query, query)
  assert.ok(templateGroups.safeParse([{ ...values, hours: 24, sip: 'all', number: '' }]).success)
  assert.equal(summaryValue('summaryCodec', '0'), 'PCMU')
  assert.equal(summaryValue('summaryGroupB', 'other'), 'Без группы')
  assert.equal(summaryValue('caller', 'missing'), 'missing')
  for (const bad of [{ summarySip: '2xx' }, { summaryIpB: '300.0.0.0' }, { summaryGroupA: '' },
    { summaryCodec: '-1' }, { summarySip: '65536' }]) assert.equal(callFilters.safeParse(bad).success, false)
})

test('summary and drill-down agree for every bucket, OR, nulls, zero and multiple pages', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const ip = ipNumber('192.0.2.17')
  const directories = new Map<string,DirectoryGroup>()
  directories.set('a',{id:'a',kind:'ip',name:'Edge',entries:['192.0.2.17']})
  directories.set('b',{id:'b',kind:'ip',name:'other',entries:['192.0.2.0/24','255.255.255.255']})
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT, calldate TEXT DEFAULT '2026-12-17 10:00:00', a_ua_id, b_ua_id,
      lastSIPresponse_id, lastSIPresponseNum, connect_duration, progress_time, payload, sipcallerip, sipcalledip);
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER, lastSIPresponse TEXT);
    INSERT INTO cdr_sip_response VALUES (1,'200 OK'),(2,'486 Busy');
    CREATE TABLE cdr_next(cdr_ID TEXT, calldate TEXT);
    INSERT INTO cdr(ID,lastSIPresponse_id,lastSIPresponseNum,connect_duration,payload,sipcallerip,sipcalledip) VALUES
      ('1',1,200,0,311,${ip},0), ('2',1,200,9,316,4294967295,${ip}), ('3',2,486,NULL,NULL,NULL,${ip}),
      ('4',NULL,503,NULL,-1,0,NULL), ('5',NULL,NULL,NULL,0,${ip},0);
    INSERT INTO cdr(ID,calldate) VALUES ('6','2026-12-17 11:00:00');
  `)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const group = { number:'', sip:'all', from:'2026-12-17T10:00:00Z', to:'2026-12-17T11:00:00Z' }
    const groups = templateGroups.parse([group, { ...group, sip:'2' }])
    const calls = (filters = {}, reason = false) => filteredCalls(db, { ...callFilters.parse({ page: 2, size: 1, ...filters }), directories }, Date.now(), groups, undefined, reason ? 'sipSummary' : 'aggregate')
    function summary(key: Dimension, page = 1, filters = {}) {
      const q = aggregateCalls(calls(filters,key === 'summarySip'), key, page, false, directories).compile()
      return summaryResult(sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]) as unknown as
        Parameters<typeof summaryResult>[0], key)
    }
    for (const key of dimensions) {
      const { total, rows } = summary(key)
      const bins = statisticsQuery(calls(), key, directories).compile()
      const stats = (await cdrStatistics(sqlite.prepare(bins.sql).all(...bins.parameters as (string|number)[]) as unknown as
        Parameters<typeof cdrStatistics>[0], key))!
      assert.equal(stats.total.calls, total)
      assert.equal(stats.total.answered, 2)
      assert.equal(stats.total.acd, 4.5)
      assert.equal(stats.rows.length, rows.length)
      assert.equal(total, 5)
      assert.equal(rows.reduce((sum, r) => sum + r.calls, 0), total)
      for (const row of rows) {
        assert.equal(stats.rows.find(r => r.value === row.value)?.calls, row.calls)
        const q = calls({ [key]: row.value }).select('cdr.ID').compile()
        assert.equal(sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]).length, row.calls)
      }
    }
    assert.deepEqual(summary('summarySip').rows[0], {
      value: '200', reason: '200 OK', calls: 2, answered: 2, talk: 9, average: 5,
    })
    assert.deepEqual(summary('summaryCodec').rows.map(r => [r.value, r.calls]), [['missing',2], ['311',2], ['0',1]])
    assert.equal(summary('summaryIpA', 1, {summarySip:'486'}).rows[0]?.talk, null)
    assert.equal(summary('summaryIpB', 1, {summaryGroupA:'Edge'}).rows[0]?.talk, 0)
    assert.equal(summary('summarySip', 1, {summaryIpA:'255.255.255.255'}).total, 1)
    assert.equal(summary('summaryIpB', 1, {summaryGroupB:'other'}).rows[0]?.value, '0.0.0.0')
    assert.deepEqual(summary('summarySip', 1, {summarySip:'404'}), {total:0, pages:0, rows:[]})
    assert.equal(summary('summarySip', 1, {summaryGroupA:'!other'}).total,1)
    assert.equal(summaryValue('summaryGroupA','!other'),'other')
    assert.throws(()=>resolveDirectories([{summaryGroupB:'other'}],['calls']),{statusCode:403})
    assert.throws(()=>resolveDirectories([],['summary'],undefined,true),{statusCode:403})
    directories.clear()
    assert.equal(summary('summarySip', 1, {summaryGroupA:'other'}).total,4)
    assert.equal(summary('summarySip', 1, {summaryGroupA:'Edge'}).total,0)
    assert.equal(summary('summarySip', 1, {summaryGroupA:'missing'}).total,1)
    for (let i = 1; i <= 50; i++) sqlite.prepare('INSERT INTO cdr(ID,sipcallerip) VALUES (?,?)').run(String(i+10),i)
    const second = summary('summaryIpA', 2)
    assert.equal(second.total, 55)
    assert.equal(second.pages, 2)
    assert.equal(second.rows.length, 4)
    assert.equal(new Set([...summary('summaryIpA').rows,...second.rows].map(r => r.value)).size, 54)
    sqlite.exec(`DELETE FROM cdr;
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<9999)
      INSERT INTO cdr(ID,lastSIPresponseNum,connect_duration,progress_time)
      SELECT i,200,i%100,i/100 FROM n`)
    const q = statisticsQuery(calls(),'summarySip').compile()
    const counts = sqlite.prepare(q.sql).all(...q.parameters as (string|number)[])
    assert.equal(counts.length, 200)
    const result = await cdrStatistics(counts as unknown as Parameters<typeof cdrStatistics>[0],'summarySip')
    assert.equal(result?.total.calls, 10000)
    assert.equal(result?.total.answered, 10000)
    assert.equal(result?.total.delays, 10000)
    assert.equal(result?.total.talk95, 94)
    assert.equal(result?.total.pdd95, 94)
    assert.equal(result?.total.network, 10000)
  } finally { await db.destroy() }
})
