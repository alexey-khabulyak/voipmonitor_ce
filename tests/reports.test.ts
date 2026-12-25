import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reportCsv, reportFilters, reportTable } from '../shared/reports.ts'
import { defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'
import { maskedFiltersAllowed } from '../shared/cdrMask.ts'
import { aggregates } from './rtp-aggregates.ts'
import { aggregateReportRows, reportData } from '../server/utils/report-data.ts'
import { reportSlot, scheduleDefault, scheduleSettings } from '../shared/reportSchedule.ts'
import { callFilters } from '../server/utils/filters.ts'

const filters = reportFilters.parse({ from: '2026-12-17T00:00:00Z', to: '2026-12-18T00:00:00Z', number: '+42' })
const stream = { ID:'1', calldate:'2026-12-17 01:00:00', slot:1, direction:4,
  saddr:1, daddr:2, Mos:34, Loss:1000, Jitter:300 }
const report = reportData(filters, await aggregateReportRows(filters, {
  bins:[{ bucket:200, code:200, talk:30, pdd:0, weight:1 }, { bucket:407, code:407, talk:null, pdd:null, weight:3 },
    { bucket:503, code:503, talk:null, pdd:null, weight:1 }],
  traffic:[{ slot:1, calls:5, answered:1, acd:30, pdd:0 }],
  streams:await aggregates('report', [stream, stream, { ...stream, ID:'2', Mos:35, Loss:999, Jitter:299 },
    { ...stream, direction:8, Mos:null, Loss:null, Jitter:null }, { ...stream, direction:0 }]),
}))!

test('manual reports preserve CDR rates, RTP sample units, boundaries and distinct calls per condition', () => {
  assert.equal(report.total.asr,20)
  assert.equal(report.total.minutes,0.5)
  assert.equal(report.unknown,1)
  assert.equal(report.sides.rtpA.calls,2)
  assert.equal(report.sides.rtpB.Mos,null)
  assert.equal(report.points[0]?.pdd,null)
  assert.equal(report.points[1]?.pdd,0)
  assert.equal(report.points[1]?.rtpA.streams,3)
  const issues = reportTable(report,'issues','en')
  assert.equal(issues.rows.length,7)
  assert.deepEqual(issues.rows[0]!.values,['MOS < 3.5','A → B',1,2])
  assert.equal(issues.rows.at(-1)?.values[0],'SIP 503')
  assert.equal(callFilters.parse(issues.rows[0]!.terms).rtpAMosMax,34)
  assert.equal(callFilters.parse(issues.rows[1]!.terms).rtpALossMin,1000)
  assert.equal(callFilters.parse(issues.rows[2]!.terms).rtpAJitterMin,300)
  for (const row of issues.rows.slice(3,6)) assert.equal(row.values[2],0)
  assert.equal(reportTable(report,'quality','en').rows.length,50)
  assert.equal(reportTable(report,'trends','ru').rows[0]?.from,Date.parse(filters.from))
  assert.equal(reportTable(report,'calls','ru').rows[0]?.values[1],5)
  for (const patch of [{ to: filters.from }, { to:'2027-01-18T00:00:00Z' }, { number:'=1+1' }, { unknown:1 }])
    assert.equal(reportFilters.safeParse({ ...filters, ...patch }).success,false)
})

test('manual report switches survive SIP and quality drill-down without changing saved schedules', () => {
  const conditions = { onlyConnected: '1', onlyCdrWithRtp: '1' } as const
  const applied = reportFilters.parse({ ...filters, ...conditions, number: '' })
  const limited = { ...report, filters: applied }
  assert.ok(maskedFiltersAllowed(applied))
  for (const tab of ['calls', 'trends', 'quality', 'issues'] as const) {
    for (const row of reportTable(limited, tab, 'en').rows) {
      const link = viewFragment({ ...defaultQuery, hours: undefined, ...applied, ...row.terms }, [])
      const query = callFilters.parse(parseJournalLink(link)?.query)
      assert.equal(query.onlyConnected, '1')
      assert.equal(query.onlyCdrWithRtp, '1')
    }
    assert.match(reportCsv(limited, tab, 'en', 'UTC'), /Only connected · Only CDR with RTP/)
    assert.match(reportCsv(limited, tab, 'ru', 'UTC'), /Только с соединением · Только CDR с RTP/)
  }
  assert.doesNotMatch(reportCsv(report, 'calls', 'en', 'UTC'), /Conditions/)
  for (const key of Object.keys(conditions)) {
    assert.equal(reportFilters.safeParse({ ...filters, [key]: '0' }).success, false)
    assert.equal(callFilters.safeParse({ ...filters, [key]: 'false' }).success, false)
    assert.equal(Object.hasOwn(reportSlot(scheduleDefault, Date.now()).filters, key), false)
  }
})

test('CSV uses the selected time zone and language, protects phone cells, and keeps missing measurements blank', () => {
  const csv = reportCsv(report,'calls','ru','Europe/Moscow')
  assert.ok(csv.startsWith('\uFEFF"Тип строки";'))
  assert.match(csv, /"2026-12-17 03:00:00"/)
  assert.match(csv, /"2026-12-17T00:00:00.000Z"/)
  assert.match(csv, /"'\+42"/)
  assert.match(csv, /"0,5"/)
  const en = reportCsv(report,'trends','en','UTC')
  assert.ok(en.startsWith('\uFEFF"Row type",'))
  assert.doesNotMatch(en, /[а-яё]/i)
  assert.equal(en.trimEnd().split('\r\n').length,25)
  assert.ok(en.split('\r\n')[1]!.endsWith('"0","0","","",""'))
  assert.ok(en.split('\r\n')[2]!.endsWith('"5","1","20","30","0"'))
  assert.match(reportCsv(report,'issues','en','UTC'), /MOS < 3.5/)
})

test('named CDR Summary keeps its grouping and SIP class for archive, drill-down and CSV', async () => {
  const definition = {description:'East',dimension:'summaryIpB',sip:'2'} as const
  const settings = scheduleSettings.parse({...scheduleDefault,summary:definition})
  const period = reportSlot(settings,Date.parse('2026-12-19T09:00:00Z')).filters
  assert.equal(period.sip,'2')
  for (const patch of [{description:'  '},{description:'x\ny'},{dimension:'caller'},{sip:'7'}])
    assert.equal(scheduleSettings.safeParse({...settings,summary:{...definition,...patch}}).success,false)
  const result = reportData(period,await aggregateReportRows(period,{definition,bins:[
    {bucket:3221225985,code:200,talk:15,pdd:1,weight:2},
    {bucket:3221225986,code:200,talk:0,pdd:0,weight:1},
  ],traffic:[],streams:[]}))!
  assert.equal(result.sip.length,1)
  assert.equal(result.sip[0]?.calls,3)
  const table = reportTable(result,'calls','en')
  assert.equal(table.columns[0],'SIP IP B')
  assert.equal(table.rows.length,3)
  assert.deepEqual(table.rows[1]?.terms,{summaryIpB:'192.0.2.1'})
  assert.equal(table.rows[2]?.values[4],0)
  assert.match(reportCsv(result,'calls','ru','UTC'),/"192.0.2.1";"2";"2"/)
})

test('calendar periods use complete days, Monday weeks and months including leap day', () => {
  const now = Date.parse('2024-03-01T03:00:00Z')
  const moscow = { ...scheduleDefault, zone:'Europe/Moscow' as const }
  const monthly = { ...moscow, frequency:'monthly' as const }
  assert.equal(reportSlot(monthly, now).filters.from,'2024-01-31T21:00:00Z')
  assert.equal(reportSlot(monthly, now).filters.to,'2024-02-29T21:00:00Z')
  assert.equal(reportSlot(monthly, now - 1, true).due,now)
  assert.equal(reportSlot(monthly, now, true).due,Date.parse('2024-04-01T03:00:00Z'))
  const weekly = { ...scheduleDefault, frequency:'weekly' as const, zone:'UTC' as const }
  assert.equal(reportSlot(weekly,now).filters.from,'2024-02-19T00:00:00Z')
  assert.equal(reportSlot(weekly,now).filters.to,'2024-02-26T00:00:00Z')
  assert.equal(reportSlot(moscow, now - 1).filters.to,'2024-02-28T21:00:00Z')
  assert.equal(reportSlot(scheduleDefault, now - 1).filters.to,'2024-02-29T00:00:00Z')
  // Clock changes: 29.03.2026 and 25.10.2026 in Berlin, a 23 and a 25 hour day.
  const berlin = { ...scheduleDefault, zone:'Europe/Berlin', clock:'02:30' }
  const spring = reportSlot(berlin, Date.parse('2026-03-29T12:00:00Z'))
  assert.deepEqual([spring.filters.from,spring.filters.to],['2026-03-27T23:00:00Z','2026-03-28T23:00:00Z'])
  assert.equal(spring.due,Date.parse('2026-03-29T01:30:00Z'))
  assert.equal(reportSlot(berlin, spring.due, true).due,Date.parse('2026-03-30T00:30:00Z'))
  const autumn = reportSlot(berlin, Date.parse('2026-10-26T12:00:00Z'))
  assert.deepEqual([autumn.filters.from,autumn.filters.to],['2026-10-24T22:00:00Z','2026-10-25T23:00:00Z'])
  assert.equal(reportSlot(berlin, Date.parse('2026-10-25T12:00:00Z')).due,Date.parse('2026-10-25T00:30:00Z'))
  assert.equal(scheduleSettings.safeParse({ ...scheduleDefault, zone:'America/New_York' }).success,true)
  for (const patch of [{ clock:'24:00' },{ zone:'bad' },{ zone:'' },{ enabled:1 },{ frequency:'hourly' },{ email:'nobody' }])
    assert.equal(scheduleSettings.safeParse({ ...scheduleDefault, ...patch }).success,false)
})
