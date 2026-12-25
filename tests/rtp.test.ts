import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { callFilters } from '../server/utils/filters.ts'
import { codecIds } from '../shared/rtp.ts'

test('RTP: exact units, valid input and contradictory conditions', () => {
  const values = callFilters.parse({rtpAMosMax:'4,5',rtpBLossMin:'0.375',rtpAJitterMin:'0',rtpBPeakMax:'0,9'})
  assert.equal(values.rtpAMosMax,45)
  assert.equal(values.rtpBLossMin,375)
  assert.equal(values.rtpAJitterMin,0)
  assert.equal(values.rtpBPeakMax,9)
  assert.deepEqual(codecIds('PCMU'),[0])
  assert.ok(codecIds('opus')?.includes(316))
  for (const bad of [
    {rtpA:'yes'}, {rtpA:'absent',rtpALossMax:'0'}, {rtpB:'absent',rtpBSrcIp:'192.0.2.1'},
    {rtpADstPort:'0'}, {rtpBSrcPort:'65536'}, {rtpASrcIp:'not-ip'}, {rtpACodec:'unknown'},
    {rtpBCodec:'65536'}, {rtpBLossMax:'100.001'}, {rtpALossMin:'0.0001'}, {rtpAMosMin:'0'},
    {rtpBMosMax:'5.1'}, {rtpAJitterMax:'1.22'}, {rtpAPeakMin:'-1'}, {rtpBPeakMin:'1',rtpBPeakMax:'0.9'},
    {rtpAMosMax:'4',rtpAMosMin:'4.1'}, {rtpBJitterMin:'1e2'}, {rtpBLossMax:['0','1']},
  ]) assert.equal(callFilters.safeParse(bad).success,false,JSON.stringify(bad))
})

test('RTP: same stream per direction, independent legs, no duplicates, zero vs missing and unknown direction', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({dialect:new SqliteDialect({database:sqlite})})
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT,calldate TEXT,a_ua_id INTEGER,b_ua_id INTEGER,lastSIPresponse_id INTEGER,
      a_mos_min_mult10 INTEGER,b_mos_min_mult10 INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 10:00:00',NULL,NULL,NULL,45,38),
      ('2','2026-12-17 10:00:00',NULL,NULL,NULL,NULL,NULL),
      ('3','2026-12-17 10:00:00',NULL,NULL,NULL,NULL,NULL),
      ('4','2026-12-17 10:00:00',NULL,NULL,NULL,NULL,NULL);
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER);
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT);
    CREATE TABLE cdr_rtp(cdr_ID TEXT,calldate TEXT,flags INTEGER,received INTEGER,
      saddr INTEGER,sport INTEGER,daddr INTEGER,dport INTEGER,payload INTEGER,
      packet_loss_perc_mult1000 INTEGER,avgjitter_mult10 INTEGER,maxjitter_mult10 INTEGER,
      mos_f1_mult10 INTEGER,mos_f2_mult10 INTEGER,mos_adapt_mult10 INTEGER);
    INSERT INTO cdr_rtp VALUES
      ('1','2026-12-17 10:00:00',22,100,3221225985,1000,3221225986,2000,316,0,1,7,30,45,44),
      ('1','2026-12-17 10:00:00',4,250,3221225985,3000,3221225986,4000,0,2000,56,89,32,NULL,35),
      ('1','2026-12-17 10:00:00',10,99,3221225986,2000,3221225985,1000,8,375,2,8,38,38,38),
      ('2','2026-12-17 10:00:00',6,10,3221225985,5000,NULL,NULL,311,NULL,NULL,NULL,NULL,NULL,NULL),
      ('2','2026-12-17 10:00:00',10,0,NULL,NULL,NULL,NULL,316,0,0,0,NULL,NULL,NULL),
      ('3','2026-12-16 10:00:00',6,300,NULL,NULL,NULL,NULL,316,0,0,0,45,45,45),
      ('4','2026-12-17 10:00:00',NULL,10,NULL,NULL,NULL,NULL,316,0,0,0,NULL,NULL,NULL);
  `)
  try {
    function ids(params: Record<string,string>) {
      const q = filteredCalls(db,callFilters.parse(params),Date.parse('2026-12-17T11:00:00Z'))
        .select('cdr.ID').orderBy('cdr.ID').compile()
      return sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]).map(r=>r.ID)
    }
    assert.deepEqual(ids({}),['1','2','3','4'])
    assert.deepEqual(ids({rtpA:'present'}),['1','2'])
    assert.deepEqual(ids({rtpA:'present',rtpB:'absent'}),['2'])
    assert.deepEqual(ids({rtpA:'absent',rtpB:'absent'}),['3'])
    assert.deepEqual(ids({rtpACodec:'Opus'}),['1','2'])
    assert.deepEqual(ids({rtpACodec:'316'}),['1'])
    assert.deepEqual(ids({rtpASrcPort:'1000',rtpALossMin:'2'}),[])
    assert.deepEqual(ids({rtpACodec:'PCMU',rtpAMosMin:'3.2',rtpAMosMax:'3.2'}),['1'])
    assert.deepEqual(ids({rtpASrcIp:'192.0.2.1',rtpADstIp:'192.0.2.2',rtpASrcPort:'1000',rtpADstPort:'2000',
      rtpAMosMin:'4.5',rtpACodec:'Opus',rtpALossMax:'0',rtpAJitterMax:'0.1',rtpAPeakMin:'0.7',
      rtpBCodec:'PCMA',rtpBMosMax:'3.8',rtpBLossMin:'0,375',rtpBLossMax:'0.375'}),['1'])
    assert.deepEqual(ids({rtpALossMax:'0'}),['1'])
    assert.deepEqual(ids({rtpAMosMax:'5'}),['1'])
    assert.deepEqual(ids({rtpAJitterMin:'0'}),['1'])
    assert.deepEqual(ids({rtpBLossMin:'0.376'}),[])
  } finally { await db.destroy() }
})
