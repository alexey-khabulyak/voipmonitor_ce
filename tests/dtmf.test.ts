import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { dtmfTimes, dtmfDigits, dtmfEvent } from '../server/utils/dtmf-query.ts'

test('DTMF details expose only ordered offsets for the selected CDR and date', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`
    CREATE TABLE cdr(ID INTEGER, calldate TEXT, id_sensor INTEGER, caller TEXT, called TEXT);
    INSERT INTO cdr VALUES (1,'2026-12-17 10:00:00',1,'1001','1002'),(2,'2026-12-17 10:00:00',2,'1003','1004');
    CREATE TABLE cdr_dtmf(cdr_ID INTEGER,calldate TEXT,firsttime REAL,dtmf TEXT);
    INSERT INTO cdr_dtmf VALUES (1,'2026-12-17 10:00:00',3.75,'#'),(1,'2026-12-17 10:00:00',0,'1'),
      (1,'2026-12-16 10:00:00',5,'2'),(1,'2026-12-17 10:00:00',NULL,'3'),
      (3,'2026-12-17 10:00:00',1,'4');
  `)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const read = (id: string, date = '2026-12-17 10:00:00') => {
      const q = dtmfTimes(db, id, date).compile()
      return sqlite.prepare(q.sql).all(...q.parameters as string[]).map(row => ({ ...row }))
    }
    assert.deepEqual(read('1'), [{firsttime:null}, {firsttime:0}, {firsttime:3.75}])
    assert.deepEqual(read('1', '2026-12-16 10:00:00'), [])
    assert.deepEqual(read('2'), [])
    assert.deepEqual(read('3'), [])
    const rule = { sensors:'1',ips:'',numbers:'100%',combine:'all',proxy:false } as const
    const reveal = (numbers: string, date = '2026-12-17 10:00:00') => {
      const q = dtmfDigits(db,'1',date,[rule,{...rule,numbers}]).compile()
      return sqlite.prepare(q.sql).all(...q.parameters as string[]).map(r =>
        dtmfEvent({firsttime:r.firsttime as number | null,dtmf:r.dtmf as string | null}))
    }
    assert.deepEqual(reveal('1002'),[{offset:null,digit:'3'},{offset:0,digit:'1'},{offset:3.75,digit:'#'}])
    assert.deepEqual(reveal('1003'),[])
    assert.deepEqual(reveal('1002','2026-12-16 10:00:00'),[])
    sqlite.exec("INSERT INTO cdr_dtmf VALUES (1,'2026-12-17 10:00:00',0,'1')")
    assert.equal(reveal('1002').filter(e=>e.digit==='1').length,2)
  } finally { await db.destroy() }
})

test('DTMF reveal returns one symbol per event and never arbitrary database text', () => {
  for (const dtmf of '0123456789AabcdD*#')
    assert.deepEqual(dtmfEvent({firsttime:0,dtmf}),{offset:0,digit:dtmf.toUpperCase()})
  for (const dtmf of [null,'','12','*#','X','secret','<','a\n'])
    assert.deepEqual(dtmfEvent({firsttime:null,dtmf}),{offset:null,digit:null})
})
