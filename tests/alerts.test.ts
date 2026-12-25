import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { callFilters } from '../server/utils/filters.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { timelineQuery } from '../server/utils/cdr-charts.ts'
import { measureAlert } from '../server/utils/alert-query.ts'
import { alertRule, alertFilters, assessAlert } from '../shared/alerts.ts'
import { defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'

const rule = alertRule.parse({ name: 'SIP', enabled: true, metric: 'asr', comparison: 'lt', threshold: 50,
  minimum: 2, minutes: 5, sip: 'all', exclude: '401, 407', side: 'rtpA' })
const end = Date.parse('2026-12-17T00:05:00Z')
const equal = { samples: 2, value: 50 }
const low = { samples: 2, value: 0 }

test('alert thresholds are explicit at equality and zero traffic differs from missing data', () => {
  for (const comparison of ['lt','gt','lte','gte'] as const) {
    assert.equal(assessAlert({ ...rule, comparison }, end, equal).status, comparison.length === 2 ? 'normal' : 'alarm')
  }
  assert.equal(assessAlert(rule, end, { samples: 1, value: 0 }).status, 'insufficient')
  assert.equal(assessAlert(rule, end, { samples: 0, value: null }).status, 'insufficient')
  assert.equal(assessAlert({ ...rule, metric: 'calls' }, end, { samples: 0, value: 0 }).status, 'alarm')
  for (const input of [{ threshold: 101 }, { threshold: 0.0001 }, { exclude: '!407' }, { minutes: 120 },
    { exclude: '407,400%' }, { side: 'out' }, { minimum: 0 }, { name: ' ' }, { sql: 'true' }]) {
    assert.equal(alertRule.safeParse({ ...rule, ...input }).success, false)
  }
  const filters = alertFilters(rule, end)
  assert.deepEqual(filters, { from: '2026-12-17T00:00:00Z', to: '2026-12-17T00:05:00Z', timeField: 'callend', sip: 'all', codeRule: '!401,!407' })
  const query = { ...defaultQuery, hours: undefined, ...filters, rtpA: 'present' as const }
  assert.deepEqual(parseJournalLink(viewFragment(query, []))?.query, JSON.parse(JSON.stringify(query)))
})

test('CDR alerts apply SIP exclusions and half-open bounds, RTP averages use only measured streams on one side', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const dialect = new SqliteDialect({ database: {
    close: () => sqlite.close(),
    prepare(query) {
      const statement = sqlite.prepare(query)
      return {
        reader: true,
        all: values => statement.all(...values as string[]),
        iterate: values => statement.iterate(...values as string[]),
        run: () => { throw new Error('Expected only SELECT statements') },
      }
    },
  } })
  const db = new Kysely<Schema>({ dialect })
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT,calldate TEXT,connect_duration,progress_time,lastSIPresponseNum,
      a_ua_id,b_ua_id,lastSIPresponse_id,a_mos_min_mult10,b_mos_min_mult10);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 00:00:00',0,1,200,NULL,NULL,NULL,43,37),
      ('2','2026-12-17 00:01:00',NULL,3,503,NULL,NULL,NULL,NULL,NULL),
      ('3','2026-12-17 00:01:00',NULL,NULL,407,NULL,NULL,NULL,NULL,NULL),
      ('4','2026-12-17 00:05:00',21,3,200,NULL,NULL,NULL,NULL,NULL);
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER);
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT);
    CREATE TABLE cdr_rtp(cdr_ID TEXT,calldate TEXT,flags,received,mos_f1_mult10,mos_adapt_mult10,mos_f2_mult10,
      packet_loss_perc_mult1000,avgjitter_mult10);
    INSERT INTO cdr_rtp VALUES
      ('1','2026-12-17 00:00:00',6,100,NULL,NULL,NULL,250,10),
      ('1','2026-12-17 00:00:00',4,90,NULL,NULL,255,750,50),
      ('1','2026-12-17 00:00:00',10,4,NULL,NULL,NULL,0,20),
      ('1','2026-12-17 00:00:00',6,0,NULL,NULL,NULL,20,20),
      ('1','2026-12-17 00:00:01',6,20,NULL,NULL,NULL,20,20);
    ALTER TABLE cdr ADD COLUMN callend TEXT;
    UPDATE cdr SET callend=calldate;`)
  try {
    // Match the sensor's completed calls, including a previous day but not older partitions.
    sqlite.exec(`INSERT INTO cdr(ID,calldate,callend,connect_duration,progress_time,lastSIPresponseNum) VALUES
      ('5','2026-12-16 23:30:00','2026-12-17 00:03:00',1980,2,200),
      ('6','2026-12-17 00:04:00','2026-12-17 00:06:00',120,1,200),
      ('7','2026-12-15 23:00:00','2026-12-17 00:02:00',90000,1,200)`)
    assert.deepEqual(await measureAlert(db, { ...rule, metric: 'acd' }, end), { samples: 2, value: 990 })
    assert.deepEqual(await measureAlert(db, { ...rule, metric: 'calls' }, end), { samples: 3, value: 3 })
    const link = viewFragment({ ...defaultQuery, hours: undefined, ...alertFilters(rule,end) }, [])
    const query = callFilters.parse(parseJournalLink(link)!.query)
    const source = filteredCalls(db, query, end, undefined, undefined, 'rows')
    assert.deepEqual((await source.select('cdr.ID').orderBy('cdr.ID').execute()).map(row=>row.ID),['1','2','5'])
    const chart = timelineQuery(source,end-300000,60,query.timeField).compile()
    assert.match(chart.sql,/timestampdiff\(second, [^,]+, cdr\.callend\)/i)
    assert.ok(!callFilters.safeParse({ hours:24, timeField:'callend' }).success)
    assert.ok(!callFilters.safeParse({ ...query, timeField:'other' }).success)
    sqlite.exec(`DELETE FROM cdr WHERE ID IN ('5','6','7')`)
    assert.deepEqual(await measureAlert(db, rule, end), equal)
    assert.deepEqual(await measureAlert(db, { ...rule, metric: 'calls', sip: '5' }, end), { samples: 1, value: 1 })
    for (const [metric, samples, value] of [['calls',2,2],['acd',1,0],['pdd',2,2],
      ['mos',1,4.3],['loss',2,0.5],['jitter',2,3]] as const) {
      assert.deepEqual(await measureAlert(db, { ...rule, metric }, end), { samples, value })
    }
    assert.deepEqual(await measureAlert(db, { ...rule, metric: 'mos', side: 'rtpB' }, end), { samples: 1, value: 3.7 })
    assert.deepEqual(await measureAlert(db, rule, end + 3600000), { samples: 0, value: null })
    sqlite.exec(`ALTER TABLE cdr ADD COLUMN id_sensor INTEGER;
      ALTER TABLE cdr ADD COLUMN caller TEXT;
      ALTER TABLE cdr ADD COLUMN called TEXT;
      UPDATE cdr SET id_sensor=1, caller='1001', called='2002';
      UPDATE cdr SET id_sensor=2 WHERE ID='2';
      UPDATE cdr SET caller='10010' WHERE ID='1';`)
    const group = { sensors:'1', ips:'', numbers:'', proxy:false, combine:'all' } as const
    const user = { ...group, sensors:'', numbers:'1001' }
    assert.deepEqual(await measureAlert(db, rule, end, [group]), { samples:1, value:100 })
    assert.deepEqual(await measureAlert(db, rule, end, [user]), { samples:1, value:0 })
    assert.deepEqual(await measureAlert(db, { ...rule, metric:'calls' }, end, [group,user]), { samples:0, value:0 })
    for (const side of ['rtpA','rtpB'] as const) {
      for (const metric of ['mos','jitter','loss'] as const) {
        const rtp = { ...rule, metric, side }
        assert.ok((await measureAlert(db, rtp, end, [group])).samples > 0)
        assert.deepEqual(await measureAlert(db, rtp, end, [group,user]), { samples:0, value:null })
      }
    }
  } finally { await db.destroy() }
})
