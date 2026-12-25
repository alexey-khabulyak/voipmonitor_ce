import test from 'node:test'
import assert from 'node:assert/strict'
import { summaryApiTable, summaryCsv, summaryJson, summaryRange } from '../server/utils/native-report-api.ts'
import { tableDocument } from '../server/utils/summary-document.ts'
import { webAllowed, webRequest } from '../server/utils/web-api.ts'
import type { ReportPreview } from '../shared/nativeReportPreview.ts'
import type { ServerIdentity } from '../server/utils/unrestricted.ts'

// Shape of the answer of GUI 2026.9.2 for a CDR Summary grouped by SIP caller IP, addresses replaced.
const preview:ReportPreview={group:'sipcallerip',metrics:['total_perc','duration_all','asr_all','acd_all'],from:'2026-12-24 00:00:00',
  through:'2026-12-25 23:59:59',zone:'UTC',note:null,rows:[
    {label:'192.0.2.199',count:430,total_perc:94.3,duration_all:null,asr_all:0,acd_all:null},
    {label:'198.51.100.181',count:4,total_perc:0.9,duration_all:0.2,asr_all:50,acd_all:7},
  ]}

test('reportSummary for the stock database answers like the original: sep line, semicolons, its headings and string values',()=>{
  const table=summaryApiTable(preview)
  assert.deepEqual(table.headings,['sip caller IP / host name','total CDR','%','∑ minutes','ASR','ACD'])
  assert.equal(summaryCsv(table),'sep=;\nsip caller IP / host name;total CDR;%;∑ minutes;ASR;ACD\n192.0.2.199;430;94.3;;0;\n198.51.100.181;4;0.9;0.2;50;7\n')
  assert.deepEqual(summaryJson(table),[
    {'sip caller IP / host name':'192.0.2.199','total CDR':'430','%':'94.3','∑ minutes':'','ASR':'0','ACD':''},
    {'sip caller IP / host name':'198.51.100.181','total CDR':'4','%':'0.9','∑ minutes':'0.2','ASR':'50','ACD':'7'}])
  const called=summaryApiTable({...preview,group:'sipcalledip'})
  assert.equal(summaryCsv(called).split('\n')[1],'sip called IP / host name;total CDR;%;∑ minutes;ASR;ACD')
  assert.deepEqual(summaryJson(called)[0],{
    'sip called IP / host name':'192.0.2.199','total CDR':'430','%':'94.3','∑ minutes':'','ASR':'0','ACD':''})
  // Number plus domain adds a column. A value with a separator is quoted.
  const domains=summaryApiTable({...preview,group:'caller_number_domain',metrics:['mos_all','response_time_100_all','pdd_all'],
    rows:[{label:'10;01',domain:'pbx.example.org',count:2,mos_all:4.5,response_time_100_all:12,pdd_all:1.5},{label:'say "hi"',domain:null,count:1}]})
  assert.deepEqual(domains.headings,['caller number','domain','total CDR','MOS','100 Trying delay','PDD'])
  assert.equal(summaryCsv(domains),'sep=;\ncaller number;domain;total CDR;MOS;100 Trying delay;PDD\n"10;01";pbx.example.org;2;4.50;12;1.500\n"say ""hi""";;1;;;\n')
  assert.equal(summaryCsv(summaryApiTable({...preview,rows:[]})),'sep=;\nsip caller IP / host name;total CDR;%;∑ minutes;ASR;ACD\n')
})

test('reportSummary protects spreadsheet cells without mutating JSON or changing separator quoting',()=>{
  for(const label of ['=1+1','+1+1','-1+1','\t @SUM(1)','\uFEFF＝1','\u200B＋1','\0+1*2']) {
    const table=summaryApiTable({...preview,group:'a_ua',metrics:[],rows:[{label,count:2}]})
    assert.equal(summaryCsv(table),"sep=;\nuser agent - caller;total CDR\n'"+label.replaceAll('\0','')+";2\n")
    assert.equal(summaryJson(table)[0]?.['user agent - caller'],label)
  }
  const table={headings:['caller number','domain'],lines:[['00123','\n=1;"x"']]}
  assert.equal(summaryCsv(table),"sep=;\ncaller number;domain\n00123;\"'\n=1;\"\"x\"\"\"\n")
})

test('a date without a time ends its day, a full time stamp is taken as given',()=>{
  const from='2026-12-24 00:00:00'
  assert.deepEqual(summaryRange({datetime_from:from,datetime_to:'2026-12-25 00:00:00',dateOnlyTo:true}),{from,through:'2026-12-25 23:59:59'})
  assert.deepEqual(summaryRange({datetime_from:from,datetime_to:'2026-12-25 00:00:00',dateOnlyTo:false}),{from,through:'2026-12-25 00:00:00'})
  assert.deepEqual(summaryRange({datetime_from:from,datetime_to:'2026-12-24 12:00:00',dateOnlyTo:false}),{from,through:'2026-12-24 12:00:00'})
})

test('the stock 31-day limit includes the entire last date or the last explicit second',()=>{
  const range=(from:string,to:string)=>{
    const request=webRequest.parse({user:'reader',password:'fake',task:'reportSummary',
      params:{report_name:'Demo',datetime_from:from,datetime_to:to}})
    assert.equal(request.task,'reportSummary')
    return summaryRange(request.params)
  }
  assert.equal(range('2026-03-01','2026-03-31').through,'2026-03-31 23:59:59')
  assert.equal(range('2026-03-01 12:00:00','2026-04-01 11:59:59').through,'2026-04-01 11:59:59')
  assert.equal(range('2026-03-01 23:59:59','2026-03-01').through,'2026-03-01 23:59:59')
  for(const to of ['2026-04-01','2026-04-01 00:00:00']) {
    assert.throws(()=>range('2026-03-01',to),{statusCode:400})
  }
  assert.throws(()=>range('2026-03-01 12:00:00','2026-04-01'),{statusCode:400})
})

test('a stock profile calls reportSummary only when it may preview reports, never with restrictions',()=>{
  const user={id:'gui:7',name:'reader',provider:'voipmonitor',pending:false,grants:['calls','details'],
    nativeActions:{auditMode:0,journals:'none',fax:false,uploadPcap:false,messageFile:false,reportDefinitions:true,reportPreview:['sipcallerip']}} as unknown as ServerIdentity
  assert.ok(webAllowed(user,'reportSummary'))
  for(const actions of [{reportDefinitions:undefined},{reportPreview:[]},{reportPreview:undefined},{simpleCdr:true}])
    assert.ok(!webAllowed({...user,nativeActions:{...user.nativeActions,...actions}} as ServerIdentity,'reportSummary'),JSON.stringify(actions))
  assert.ok(!webAllowed({...user,grants:['calls']},'reportSummary'))
  assert.ok(!webAllowed({...user,restricted:true,scopes:[{sensors:'1',ips:'',numbers:'',combine:'all',proxy:false}]} as ServerIdentity,'reportSummary'))
  // The other two methods stay local.
  for(const task of ['getDashboardPanel','handleActiveCall'] as const) assert.ok(!webAllowed(user,task))
})

test('the table document renders any number of columns as escaped HTML, PNG and paged PDF',()=>{
  const table={headings:['<group>','total CDR','%'],lines:Array.from({length:60},(_,i)=>['192.0.2.'+i+' & co',String(i),'1.0'])}
  const html=tableDocument('html','report <A&B>','2026-12-24 - 2026-12-25 (UTC)',table)
  assert.equal(html.contentType,'text/html; charset=utf-8')
  assert.match(String(html.body),/<h1>report &lt;A&amp;B&gt;<\/h1>/)
  assert.match(String(html.body),/<th>&lt;group&gt;<\/th>/)
  assert.equal((String(html.body).match(/<tr>/g)??[]).length,61)
  const png=tableDocument('png','report','period',table)
  assert.equal(Buffer.from(png.body as Uint8Array).subarray(0,8).toString('latin1'),'\x89PNG\r\n\x1a\n')
  const pdf=tableDocument('pdf','report','period',table)
  assert.equal(Buffer.from(pdf.body as Uint8Array).subarray(0,5).toString('latin1'),'%PDF-')
  assert.equal(Buffer.from(tableDocument('pdf','empty','period',{headings:['a'],lines:[]}).body as Uint8Array).subarray(0,5).toString('latin1'),'%PDF-')
})
