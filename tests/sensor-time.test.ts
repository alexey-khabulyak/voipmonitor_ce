import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, sql } from 'kysely'
import { sensorEpoch,sensorStamp } from '../shared/sensorTime.ts'
import { sensorBoundary,sensorRange,sensorUtcColumn } from '../server/utils/sensor-clock.ts'
import { sqlDate } from '../server/utils/filters.ts'
import { cdrExpiry } from '../server/utils/cdr-feed.ts'

test('sensor DATETIME, UTC ranges and subsecond file keys are distinct',()=>{
  const ms=Date.parse('2026-03-20T23:59:59.234Z')
  assert.equal(sensorStamp(ms,'UTC'),'2026-03-20 23:59:59')
  assert.equal(sensorEpoch('2026-03-21 05:29:59.234567','Asia/Kolkata'),ms)
  assert.ok(Number.isNaN(sensorEpoch('2026-10-25 02:15:00','Europe/Berlin')))
  assert.ok(Number.isNaN(sensorEpoch('2026-03-29 02:15:00','Europe/Berlin')))
  assert.throws(()=>sensorStamp(ms,'bad/zone'),RangeError)
})
test('journal, alert and report bounds in sensor time with UTC buckets across DST',()=>{
  const db=new Kysely({ dialect:{
    createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler(),
  }})
  const prev=process.env.NUXT_PUBLIC_SENSOR_TIMEZONE
  try {
    process.env.NUXT_PUBLIC_SENSOR_TIMEZONE='Europe/Berlin'
    const now=Date.parse('2026-03-29T01:15:00Z')
    assert.equal(sqlDate(new Date(now)),'2026-03-29 03:15:00')
    assert.equal(sensorBoundary('2026-03-29 00:15:00.555666'),'2026-03-29 01:15:00.555666')
    assert.deepEqual(sensorRange(1,now),['2026-03-29 01:15:00','2026-03-29 03:15:00.999999'])
    const expr=sensorUtcColumn(sql`calldate`,'2026-03-28 00:00:00','2026-03-30 00:00:00').compile(db)
    assert.match(expr.sql,/timestampadd\(second,case when calldate</)
    assert.deepEqual(expr.parameters,['2026-03-29 03:00:00',-3600,-7200])
    assert.match(cdrExpiry([{hours:1}],now).compile(db).sql,/timestampdiff.*timestampadd/)
  } finally {
    if(prev==null) delete process.env.NUXT_PUBLIC_SENSOR_TIMEZONE
    else process.env.NUXT_PUBLIC_SENSOR_TIMEZONE=prev
  }
})
