import test from 'node:test'
import assert from 'node:assert/strict'
import { timePeriod, withinPeriodLimit, type TimePeriod } from '../shared/timePeriods.ts'
import { periodWindows } from '../server/utils/period-windows.ts'
import { directoryData } from '../shared/directories.ts'
import { directoryView,resolveDirectories } from '../server/utils/directories.ts'
import { defaultQuery, viewFragment, parseJournalLink } from '../shared/cdrLinks.ts'
import { readTemplates,serializeTemplates } from '../shared/cdrTemplates.ts'

const windows=(input:TimePeriod,start:string,end:string)=>periodWindows(timePeriod.parse(input),
  Date.parse(start+'Z'),Date.parse(end+'Z')).map(pair=>pair.map(n=>new Date(n).toISOString().slice(0,16)))

test('time periods validate complete conditions and hide rules in restricted directories',()=>{
  const zone='Europe/Moscow'
  for(const period of [{zone},{zone,weekday:[0,1]},{zone,month:[0,12]},{zone,monthDay:[1,32]},
    {zone,clock:['09:00','09:00']},{zone,clock:['24:00','06:00']},{zone:'Not/Real',weekday:[1,2]},
    {zone,weekday:[1,7],other:true}]) assert.ok(!timePeriod.safeParse(period).success)
  const data={name:'Shift',kind:'period' as const,entries:[],note:'Team',period:timePeriod.parse({zone,weekday:[5,5]})}
  assert.deepEqual(directoryData.parse(data),data)
  assert.ok(!directoryData.safeParse({...data,period:undefined}).success)
  assert.ok(!directoryData.safeParse({...data,entries:['unexpected']}).success)
  assert.ok(!directoryData.safeParse({...data,kind:'number',entries:['1001']}).success)
  const id='907d2335-b56b-4ced-bcc7-6131ac1bfbc3'
  const read=()=>({revision:1,rows:[{id,...data}]})
  const filters={timePeriod:id}
  assert.deepEqual(directoryView(read(),true).rows,[{id,kind:'period',name:'Shift',entries:[]}])
  assert.equal(parseJournalLink(viewFragment({...defaultQuery,...filters},[]))?.query.timePeriod,id)
  const saved=serializeTemplates([{name:'shift',values:{...filters,hours:24,number:'',sip:'all'}}])
  assert.equal(readTemplates(saved).items[0]?.values.timePeriod,id)
  assert.equal(resolveDirectories([{},filters],['directories'],read)?.get(id)?.period?.zone,zone)
  assert.throws(()=>resolveDirectories([filters],['directories'],()=>({revision:2,rows:[]})),{statusCode:409})
  assert.equal(withinPeriodLimit({from:'2024-01-01',to:'2025-01-01'}),true)
  assert.equal(withinPeriodLimit({from:'2024-01-01',to:'2025-01-02'}),false)
})

test('shifts belong to the start date, clip to the search window and wrap across month and year boundaries',()=>{
  const shift:TimePeriod={zone:'Europe/Moscow',clock:['22:00','06:00'],weekday:[5,5]}
  assert.deepEqual(windows(shift,'2026-12-18T00:00','2026-12-21T00:00'),[['2026-12-18T19:00','2026-12-19T03:00']])
  assert.deepEqual(windows(shift,'2026-12-19T01:00','2026-12-19T02:00'),[['2026-12-19T01:00','2026-12-19T02:00']])
  assert.deepEqual(windows(shift,'2026-12-19T03:00','2026-12-19T04:00'),[])
  assert.deepEqual(windows({zone:'UTC',weekday:[6,7]},'2026-12-18T00:00','2026-12-22T00:00'),
    [['2026-12-19T00:00','2026-12-21T00:00']])
  assert.deepEqual(windows({zone:'UTC',weekday:[6,2],monthDay:[31,2],month:[12,1]},'2023-12-30T00:00','2024-01-05T00:00'),
    [['2023-12-31T00:00','2024-01-03T00:00']])
  assert.deepEqual(windows({zone:'UTC',monthDay:[29,29],month:[2,2]},'2024-02-01T00:00','2024-03-31T00:00'),
    [['2024-02-29T00:00','2024-03-01T00:00']])
})

test('DST gaps skip nonexistent local time, repeated hours are matched twice, and fractional offsets work',()=>{
  const shift:TimePeriod={zone:'Europe/Berlin',clock:['02:10','02:40']}
  assert.deepEqual(windows(shift,'2026-03-29T00:00','2026-03-29T06:00'),[])
  assert.deepEqual(windows(shift,'2026-10-25T00:00','2026-10-25T06:00'),
    [['2026-10-25T00:10','2026-10-25T00:40'],['2026-10-25T01:10','2026-10-25T01:40']])
  assert.deepEqual(windows({zone:'Asia/Kathmandu',clock:['09:00','10:00']},'2026-01-01T00:00','2026-01-02T00:00'),
    [['2026-01-01T03:15','2026-01-01T04:15']])
})
