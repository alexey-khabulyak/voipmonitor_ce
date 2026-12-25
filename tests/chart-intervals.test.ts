import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect, sql } from 'kysely'
import { chartIntervals, chartScale, intervalSlot } from '../server/utils/chart-intervals.ts'
import { timelinePoints } from '../server/utils/cdr-charts.ts'
import { concurrentReport } from '../server/utils/concurrent-calls.ts'
import { chartRequest } from '../shared/cdrCharts.ts'
import { wallTime } from '../shared/wallTime.ts'

const hour = 3600000
const zone = 'America/New_York'
const spring = Date.parse('2026-03-07T17:00:00Z')
const fall = Date.parse('2026-10-31T16:00:00Z')

test('calendar days keep partial endpoints, DST, skipped dates and midnight transitions', () => {
  for (const [start, hours] of [[spring,23],[fall,25]] as const) {
    const end = start+(24+hours)*hour
    const scale = chartScale(start,end,86400,zone)
    const days = chartIntervals(start,end,scale)
    assert.deepEqual(days.map(d=>(d.to-d.from)/hour),[12,hours,12])
    assert.equal(days[0]!.from,start)
    assert.equal(days.at(-1)!.to,end)
    for (const day of days.slice(1)) assert.ok(wallTime(day.from,zone).endsWith('T00:00:00'))
    assert.equal(chartScale(start,end,3600,zone),3600)
    assert.equal(chartScale(start,end,86400),86400)
  }
  const start = Date.parse('2011-12-29T10:00:00Z')
  const skipped = chartScale(start,start+48*hour,86400,'Pacific/Apia')
  assert.deepEqual(chartIntervals(start,start+48*hour,skipped).map(r=>wallTime(r.from,'Pacific/Apia').slice(0,10)),
    ['2011-12-29','2011-12-31'])
  const midnight = Date.parse('2018-11-03T03:00:00Z')
  const move = chartScale(midnight,midnight+47*hour,86400,'America/Sao_Paulo')
  assert.deepEqual(chartIntervals(midnight,midnight+47*hour,move).map(d=>(d.to-d.from)/hour),[24,23])
})

test('SQL buckets agree with half-open drill-down bounds and CPS on the long day', async () => {
  const end = fall+49*hour
  const scale = chartScale(fall,end,86400,zone)
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely({ dialect: new SqliteDialect({database:sqlite}) })
  try {
    sqlite.exec(`create table cdr(calldate text);
      insert into cdr values ('2026-11-01 03:59:59.999999'),('2026-11-01 04:00:00'),
        ('2026-11-01 05:30:00'),('2026-11-01 06:30:00'),('2026-11-02 04:59:59.999999'),('2026-11-02 05:00:00')`)
    const q = sql`select ${intervalSlot(sql`calldate`,fall,scale)} as slot,count(*) as calls from cdr group by slot`.compile(db)
    const rows = sqlite.prepare(q.sql).all(...q.parameters as (string|number)[])
    const points = timelinePoints(fall,end,scale,rows as unknown as Parameters<typeof timelinePoints>[3],[])
    assert.deepEqual(points.map(p=>p.calls),[1,4,1])
    assert.equal(points[1]!.cps,4/(25*3600))
    const stamp = (ms:number) => new Date(ms).toISOString().slice(0,19).replace('T',' ')
    for (const p of points) {
      const row = sqlite.prepare('select count(*) as n from cdr where calldate >= ? and calldate < ?').get(stamp(p.from),stamp(p.to))
      assert.equal(row!.n,p.calls)
    }
  } finally { await db.destroy() }
})

test('concurrency, peaks and immediate ACD use the same local day boundary',async()=>{
  for (const [start,hours] of [[spring,23],[fall,25]] as const) {
    const end=start+(24+hours)*hour
    const scale=chartScale(start,end,86400,zone)
    const changes=[
      {atMs:0,starts:1,ends:0,added:43200,removed:0},
      {atMs:12*hour,starts:2,ends:1,added:2*hours*3600,removed:43200},
      {atMs:(12+hours)*hour,starts:0,ends:2,added:0,removed:2*hours*3600},
    ]
    const report=(await concurrentReport(start,end,scale,changes))!
    assert.equal(report.average,(12+hours*2)/(24+hours))
    assert.deepEqual(report.points.map(p=>[p.minimum,p.peak,p.immediate]),[[1,1,43200],[2,2,hours*3600],[0,0,null]])
    assert.equal(report.peakAt,start+12*hour)
  }
})

test('chart requests only accept recognized time zones',()=>{
  const range={from:'2026-03-07T05:00:00Z',to:'2026-03-09T04:00:00Z',step:86400}
  assert.equal(chartRequest.parse({...range,zone}).zone,zone)
  for(const name of ['bad/zone','',null,[]]) assert.equal(chartRequest.safeParse({...range,zone:name}).success,false)
})
