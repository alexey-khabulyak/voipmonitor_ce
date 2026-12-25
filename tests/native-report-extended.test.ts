import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnosticTables,mosIntervals } from '../server/utils/native-report-diagnostics.ts'
import { dailyChartConfig,lineChart } from '../server/utils/native-report-plots.ts'
import { nativeMail } from '../server/utils/native-report-mail.ts'
import { proxyPairs } from '../server/utils/native-report-details.ts'
import { compareDays,comparisonConfig,trendPlot,trendConfig,groupTrend } from '../server/utils/native-report-trends.ts'

const parent={id:'2',start:'2026-12-22 08:00:50.000',seconds:90,caller:'101',called:'202',payload:8,src:'192.0.2.1',dst:'192.0.2.10',
  a:44,b:43,name:'call-2',parent:null}
const child={...parent,id:'3',start:'2026-12-22 08:00:51.000',src:parent.dst,dst:'192.0.2.2',name:'call-3',parent:'call-2',a:21,b:22}
const proxy={report_type:12,pmd_mos_border_1:3.7,pmd_mos_border_2:4.2}
test('proxy report follows a header reference to fbasename in either time order',()=>{
  const report=proxyPairs([child,parent],proxy,null)
  assert.deepEqual(report.links,['2','3'])
  assert.deepEqual(report.tables[0]?.lines,[['1','1','100.0%']])
  assert.deepEqual(report.tables[1]?.lines.map(r=>r.slice(6,8)),[['4.4 (1I)','4.3 (1E)'],['2.1 (2E)','2.2 (2I)']])
  assert.deepEqual(proxyPairs([{...parent,parent:'pair'}, {...child,parent:'pair'}],proxy,null).links,[])
  assert.deepEqual(proxyPairs([child],proxy,null).links,[])
  assert.throws(()=>proxyPairs([child,parent,parent],proxy,null),{statusCode:422})
})
test('proxy report counts self references but never flags them as a second leg',()=>{
  const report=proxyPairs([{...parent,parent:parent.name},child],proxy,null)
  assert.deepEqual(report.tables[0]?.lines,[['2','1','50.0%']])
})

test('proxy compares both directions and includes both threshold boundaries',()=>{
  const flags=(a:number,b:number,x:number,y:number)=>proxyPairs(
    [{...parent,a,b},{...child,a:x,b:y}],proxy,null).links.length
  assert.equal(flags(44,44,21,44),2)
  assert.equal(flags(44,44,44,21),0)
  assert.equal(flags(21,44,44,44),0)
  assert.equal(flags(44,21,44,44),2)
  assert.equal(flags(42,44,37,44),2)
  assert.equal(flags(44,44,38,44),0)
  assert.equal(flags(41,44,21,44),0)
})

test('diagnostic report uses ordered MOS thresholds and connected audio counts',()=>{
  const limits=mosIntervals(null)
  assert.deepEqual(limits,[3.1,3.6,4])
  assert.deepEqual(mosIntervals('[[3,"red"],[4,"yellow"]]'),[3,4])
  assert.throws(()=>mosIntervals('[[3,"x"],[2,"y"]]'),{statusCode:422})
  const tables=diagnosticTables([{ip:'192.0.2.2',total:2,connected:1,mos:[0,0,2],oneWay:0,missing:1}],limits)
  assert.equal(tables.length,2)
  assert.deepEqual(tables[0]?.lines,[['192.0.2.2','2','1','0','0','2']])
  assert.deepEqual(tables[1]?.lines,[['192.0.2.2','1','1','1']])
})

const chart={"_typeChart":"CDR","chartType":"TCH_count","title":"none","timeAxis":"TA_HOURS","typeTimeInterval":"yesterday","filters":{},"series":[{"chartType":"TCH_total","varName":"s_count_all","series":"TCHS_count_all","color":"#3377AA","sideAxis":"left","baseType":"line","fill":false,"lineType":"solid","smooth":false,"markers":false,"trend":false,"percent":false,"perMinute":false}]}
test('chart templates cannot silently lose filters or substitute another series',()=>{
  for(const other of [{filters:{caller:'101'}},{_typeChart:'REGISTER'},{timeAxis:'invalid'},
    {series:[{...chart.series[0],filter:{called:'202'}}]},{series:[{...chart.series[0],series:'TCHS_mos_avg'}]}]) {
    assert.throws(()=>dailyChartConfig(JSON.stringify({...chart,...other})),{statusCode:422})
  }
})
test('daily chart is PNG with saved dimensions, inline by CID and embedded separately for the archive',async()=>{
  const config_chart=JSON.stringify(chart)
  const row={description:'<Total>',data_table:'cdr',previous_period:0,chart_width:640,chart_height:300,config_chart}
  const cfg=dailyChartConfig(config_chart)
  const points=[{bucket:10,value:3},{bucket:11,value:2}]
  const from='2026-12-22'
  assert.throws(()=>lineChart({...row,chart_height:8000},cfg,points,from),{statusCode:422})
  const png=lineChart(row,cfg,points,from)
  const data=Buffer.from(png,'base64')
  assert.equal(data.readUInt32BE(16),640)
  assert.equal(data.readUInt32BE(20),300)
  const mail=await nativeMail({from,through:from,zone:'UTC',metrics:[],group:'by_days',note:null,rows:[],
    images:[{name:row.description,png}]},'Chart',null,null)
  assert.match(mail.html,/cid:plot-0@voipmonitor/)
  assert.match(mail.archiveHtml,/data:image\/png;base64,iVBOR/)
  assert.doesNotMatch(mail.archiveHtml,/<Total>|No matching data/)
  assert.deepEqual(mail.attachments[0]?.content,data)
})

const compare={"time_interval":"yesterday","ip_side":"src","columns":{"count_all":{},"count_connected":{}},"view_whole_day":true,"limit":10,"sort_by":"count_all","sort_dir":"DESC","chart_width":680,"chart_height":300,"chart_plotly_enable":false,"chart_columns":2,"offset_days":1,"compare_offset_days":1}
const daySeries=(day:number)=>groupTrend([1,2].flatMap(ip=>[9,10,11].map(hour=>{
  const count=(day+ip)*hour
  return {ip:'192.0.2.'+ip,hour,count_all:String(count),count_connected:String(count-5)}
})))

test('comparison matches the two source IPs and day/week offsets in the GUI preview',()=>{
  for(const days of [1,7]) {
    const cfg=comparisonConfig(JSON.stringify({...compare,offset_days:days,compare_offset_days:days}))
    const result=compareDays(cfg,['2026-12-22',days===1?'2026-12-21':'2026-12-15'],daySeries(1),daySeries(1+days))
    assert.deepEqual(result.tables[0]?.lines.map(r=>[r[0],...r.slice(2)]),[
      ['192.0.2.2','90',days===1?'120':'300'],['192.0.2.2','75',days===1?'105':'285'],
      ['192.0.2.1','60',days===1?'90':'270'],['192.0.2.1','45',days===1?'75':'255'],
    ])
    assert.equal(result.images.length,4)
    for(const plot of result.images) assert.ok(plot.png.startsWith('iVBORw0KGgo'))
  }
})
test('trend charts use only configured source IP counters and reject unsupported options',()=>{
  const config={type_chart:'count_all',typeTimeInterval:'yesterday',ip_side:'src'}
  const row={description:'Test',chart_width:640,chart_height:300,chart_scale:1,config_chart:JSON.stringify(config)}
  const chart=trendConfig(row)
  assert.ok(trendPlot(chart,daySeries(1),'2026-12-22').png.startsWith('iVBORw0KGgo'))
  assert.throws(()=>trendConfig({...row,chart_height:1201}),{statusCode:422})
  for(const extra of [{ip_side:'dst'},{filter:'x'},{type_chart:'mos_avg'}])
    assert.throws(()=>trendConfig({...row,config_chart:JSON.stringify({...config,...extra})}),{statusCode:422})
  for(const extra of [{ip_side:'dst'},{compare_offset_days:7},{columns:{foo:{}}},{ip:'192.0.2.1'}])
    assert.throws(()=>comparisonConfig(JSON.stringify({...compare,...extra})),{statusCode:422})
})
test('proxy detail limit cannot split a pair of legs',()=>{
  assert.deepEqual(proxyPairs([parent,child],proxy,1).tables[1]?.lines,[])
  assert.equal(proxyPairs([parent,child],proxy,2).tables[1]?.lines.length,2)
})
