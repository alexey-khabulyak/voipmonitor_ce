import { aggregateReportRows } from '../server/utils/report-data.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { panelParams, panelWindow } from '../server/utils/panel-request.ts'
import { drawPanel } from '../server/utils/panel-image.ts'
import { defaultDashboard, initialGrid, widgets } from '../shared/dashboard.ts'
import { gridRows, sortGrid, seriesRows, widgetRows } from '../app/lib/panel-data.ts'
import { dashboardData } from '../server/utils/dashboard.ts'

const layout=defaultDashboard()
layout.items=widgets.map(id=>({id,wide:false}))
const params=panelParams.parse({dashboard:'Daily',panel:'Call trends'})
const now=Date.parse('2026-03-09T10:36:29.800Z')
const stamp=(ms:number)=>new Date(ms).toISOString()
const range={from:'2026-03-08T10:36:30Z',to:'2026-03-09T10:36:30Z'}

test('panel windows ignore absolute input and honor local calendar boundaries, including DST',()=>{
  const window=(type:string,zone='Europe/Moscow')=>panelWindow(layout.period,{type},zone,now)
  assert.deepEqual(panelWindow(layout.period,{from:'2022-01-01',to:'2022-01-02'},'UTC',now),range)
  assert.throws(()=>panelWindow(range,undefined,'UTC',now),{statusCode:400})
  assert.deepEqual(window('last_24hours'),range)
  assert.equal(window('last_5minutes').from,'2026-03-09T10:31:30Z')
  assert.equal(window('this_hour').from,'2026-03-09T10:00:00Z')
  assert.equal(window('this_day').from,'2026-03-08T21:00:00Z')
  assert.equal(window('this_week_m').from,'2026-03-08T21:00:00Z')
  assert.equal(window('this_week_s').from,'2026-03-07T21:00:00Z')
  assert.equal(window('this_month').from,'2026-02-28T21:00:00Z')
  assert.deepEqual(window('yesterday','America/New_York'),{from:'2026-03-08T05:00:00Z',to:'2026-03-09T04:00:00Z'})
  assert.equal(panelWindow(range,{type:'custom',last_days:1,last_minutes:6},'UTC',now).from,'2026-03-08T10:30:30Z')
})

test('standard and custom widgets share visible CSV fields, nulls and sorting with the Dashboard',async()=>{
  const data=dashboardData(range,await aggregateReportRows(range,{bins:[{bucket:200,code:200,talk:0,pdd:2,weight:1}],
    traffic:[{slot:0,calls:1,answered:1,acd:0,pdd:2}],streams:[]}))!
  const t=(s:string)=>s
  for(const id of widgets.slice(0,7)){
    const rows=widgetRows(id,data,'acd',t,stamp)
    assert.ok(rows[0]?.length)
    assert.ok(rows.every(row=>row.length===rows[0]!.length))
  }
  assert.equal(widgetRows('traffic',data,'acd',t,stamp)[1]![2],0)
  assert.equal(widgetRows('traffic',data,'acd',t,stamp)[2]![2],null)
  const values={answered:1,acd:0,pdd:1,mosA:null,mosB:null,lossA:null,lossB:null,delayA:null,delayB:null}
  const grid=initialGrid()
  const sorted=sortGrid([{key:'a',calls:3,...values},{key:'b',calls:4,...values}],grid)
  assert.deepEqual(gridRows(sorted,grid,t)[1],['b',4,1,0])
  assert.equal(seriesRows([{from:0,to:10}],[{label:'ASR',values:[null]}],t,stamp)[1]![2],null)
})

test('PNG keeps requested dimensions for data grids and multi-axis series with missing points',()=>{
  const points=[0,1,2,3].map(from=>({from,to:from+1}))
  const lines=[
    {label:'Calls',id:'calls',axis:'left' as const,type:'bar' as const,colour:'#3576ca',values:[4,0,3,1]},
    {label:'ASR',id:'asr',axis:'right' as const,type:'area' as const,colour:'#c77833',smooth:true,filled:true,values:[0,80,null,100]},
  ]
  for (const plot of [undefined,{lines,points,left:4,right:100}]) {
    const png=drawPanel({...params,width:620,height:265},'en','UTC',range,[['Calls'],[0]],plot)
    assert.equal(png.readUInt32BE(),0x89504e47)
    assert.equal(png.readUInt32BE(16),620)
    assert.equal(png.readUInt32BE(20),265)
  }
})
