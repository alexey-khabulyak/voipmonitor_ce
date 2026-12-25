import test from 'node:test'
import assert from 'node:assert/strict'
import { outputChange, outputColumns, outputOptions, outputPatch, type ReportOutput } from '../shared/nativeReportOutput.ts'
import { outputEdits } from '../server/utils/native-report-output.ts'
import { nativeReportTables } from '../server/utils/native-reports.ts'

const revision='a'.repeat(64)
const policy={fields:outputColumns,columns:outputColumns,interval:true,summary:true}
const parse=(patch:unknown)=>outputChange.parse({revision,patch})

test('report output has strict columns, bounded integers and plain utf8mb3 notes',()=>{
  for (const patch of [{},{disable:0},{email:'someone@example.invalid'},{note:''},{note:'<b>test</b>'},
    {note:'🙂'},{note:'ж'.repeat(32768)},{note:'a\0b'},{send_if:3},{send_if:'1'},{add_note2email:2},
    {disable_hyperlinks:true},{maximum_oldest_cdr_hour:169},{maximum_oldest_cdr_min:61},
    {cdr_report_max_lines_in_body:-1},{cdr_report_max_lines_in_body:2147483648},
    {cdr_report_max_lines_in_body:1.5},{csv_attachment_format:'zip'}]) assert.throws(()=>parse(patch))
  parse({send_if:2,maximum_oldest_cdr_hour:168,maximum_oldest_cdr_min:60,note:'Привет!\nSecond line',
    cdr_report_max_lines_in_body:0,csv_attachment_format:'csv_zip'})
  parse({note:null,csv_attachment_format:null,cdr_report_max_lines_in_body:null})
})

test('report output follows type, interval and summary grouping without guessing absent schema fields',()=>{
  const keys=(type:number,group:string|null=null,mode='every')=>outputOptions(policy,type,group,mode,1).fields
  const common=['note','add_note2email','disable_hyperlinks']
  for (const type of [11,113,114,115]) assert.deepEqual(keys(type),common)
  assert.deepEqual(keys(116),[...common,'send_if'])
  for (const type of [1,12,14]) {
    assert.deepEqual(keys(type),outputColumns)
    assert.ok(!keys(type,null,'at').includes('maximum_oldest_cdr_hour'))
  }
  for(const type of [17,50]) assert.deepEqual(keys(type),[...common,'send_if','cdr_report_in_attachment','csv_attachment_format'])
  assert.deepEqual(keys(14,'number_of_calls','at'),[...common,'send_if'])
  for (const group of ['by_minutes','by_hours','by_days']) {
    assert.ok(!keys(14,group).includes('cdr_report_max_lines_in_body'))
    assert.ok(keys(14,group).includes('csv_attachment_format'))
  }
  assert.deepEqual(outputOptions({...policy,interval:false,summary:false},14,null,'every',1).fields,[...common,'send_if'])
  assert.deepEqual(outputOptions({...policy,fields:['csv_attachment_format']},1,null,null,0).fields,[])
})

test('output edits preserve hidden attachment format and enforce the locked snapshot',()=>{
  const report:ReportOutput={revision,type:1,fields:['cdr_report_in_attachment','csv_attachment_format','note'],
    values:{cdr_report_in_attachment:0,csv_attachment_format:'csv_plain',note:null,send_if:0}}
  assert.deepEqual(outputPatch(report.values,{...report.values,csv_attachment_format:'ods',note:'Hi'}),{note:'Hi'})
  assert.throws(()=>outputEdits(report,parse({csv_attachment_format:'ods'})),{statusCode:400})
  assert.throws(()=>outputEdits(report,parse({send_if:1})),{statusCode:403})
  assert.throws(()=>outputEdits(report,parse({note:null})),{statusCode:400})
  assert.throws(()=>outputEdits(report,{...parse({note:'Hi'}),revision:'0'.repeat(64)}),{statusCode:409})
  assert.deepEqual(outputEdits(report,parse({cdr_report_in_attachment:1,csv_attachment_format:'ods'})),
    [{key:'cdr_report_in_attachment',value:1},{key:'csv_attachment_format',value:'ods'}])
})

test('output needs readable scope and at least one writable output column',()=>{
  const cols=(source:string,keys:string[])=>keys.map(col=>({source,col}))
  const base=[...cols('daily_reports',['id','descr','owner_uid','private','report_type','disable','timezone',
    'last_run_at','report_last_days','owner_uid_custom_login','disable_hyperlinks']),
    ...cols('daily_reports_users_groups',['daily_reports_id','type','user_id','group_id']),
    ...cols('users',['can_reports_edit']),...cols('groups',['can_reports_edit'])]
  assert.equal(nativeReportTables(base).output,undefined)
  const withNote=[...base,{source:'daily_reports',col:'note',can_update:'1'}]
  assert.deepEqual(nativeReportTables(withNote).output,{columns:['note','disable_hyperlinks'],fields:['note'],summary:false,interval:false})
  assert.equal(nativeReportTables(withNote.filter(c=>c.col!=='owner_uid_custom_login')).output,undefined)
})
