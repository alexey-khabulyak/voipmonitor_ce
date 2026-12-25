import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { nativeAuditCalls } from '../server/utils/native-audit.ts'
import { auditCriteria, criterionSql } from '../server/utils/native-audit-replay.ts'
import { sql } from 'kysely'
import { nativeFilterData } from '../shared/nativeAuditFilter.ts'
import type { ServerIdentity } from '../server/utils/unrestricted.ts'

test('the supported form round trips without accepting partial filters or arbitrary GUI parameters',()=>{
  const data=nativeFilterData({caller:'+009',called:'22',sourceIp:'192.0.2.1',destinationIp:'192.0.2.2',
    sourcePort:5060,destinationPort:5061,sipCode:200})
  assert.deepEqual(auditCriteria(data!),[
    {field:'caller',value:'+009',match:'contains'}, {field:'called',value:'22',match:'contains'},
    {field:'sourceIp',value:'192.0.2.1',match:'exact'}, {field:'destinationIp',value:'192.0.2.2',match:'exact'},
    {field:'sourcePort',value:'5060',match:'exact'}, {field:'destinationPort',value:'5061',match:'exact'},
    {field:'sipCode',value:'200',match:'exact'},
  ])
  assert.deepEqual(auditCriteria('{"fcaller":"500","fcallerd_type":"0","frec_filter_sections":"Numbers"}'),
    [{field:'number',value:'500',match:'exact'}])
  for(const raw of ['','not json','{"fdatefrom":"2026-02-29"}','{"fdateto":"2026-02-01 00:00:00"}',
    '{"fdatefrom":"2026-02-02","fdateto":"2026-02-01 23:59:59"}','[]','{}','null','{"frec_filter_sections":"Numbers"}',
    '{"fsipresponse":200,"__proto__":{}}','{"fcallerd_type":1,"fcaller":"500%"}',
    '{"fcaller":"123","fcalled":"500","fcallerd_type":0}','{"fcaller":"123","fcallerd_type":1,"fcallerd_search_type":4}',
    '{"fsipresponse":200,"user_id":999}','{"fsipresponse":200,"dtmf":"1234"}',
    '{"fsipresponse":"200 OR 1"}','{"fsipresponse":[200]}','{"fsipresponse":200,"fcallerd_type":0}',
    '{"fsipcallerip":"192.0.2.999","fsipcallerdip_type":1}','{"fsipcallerport":65536,"fsipcallerdport_type":1}'])
    assert.equal(auditCriteria(raw),null,raw)
})

test('replay reads the event and live policy in one transaction, never the author’s credentials',async()=>{
  const admin:ServerIdentity={id:'gui:8',name:'admin',pending:false,provider:'voipmonitor',
    grants:['users','groups','audit','calls','details'],nativeAuditLinks:{single:true,batch:true,filter:true}}
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const event={uid:64,filter_data:'{"fcaller":"560","fcallerd_type":0,"fcallerd_search_type":1}'}
  const author={id:64,username:'example',can_cdr:1,id_group:null,blocked:0,ip:'',domain:'lab.example',
    number:null,vlan:null,custom_headers_cdr:null,custom_headers_message:null,ip_with_proxy:0,ip_number_domain_or:0,
    password_expired:0,max_bad_login_attempt:null,password_expiration_days:null,relogin_after_inactivity:null,
    logout_after_inactivity:null,simple_cdr:0,show_only_connected_calls:0,no_rtp:0,hide_cdr_groups:0}
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!.sql
      if(q.includes('from audit_log a')) return {rows:[event]}
      if(q.includes('from users where')) return {rows:[author]}
      if(q.includes('from users_sensors')) return {rows:[{groupId:null,sensor:41}]}
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  try {
    const page=await nativeAuditCalls(db,admin,120,2,'Europe/Moscow')
    assert.equal(page.criteria?.[0]?.field,'from')
    assert.match(page.criteria![0]!.value,/ 21:00:00$/)
    assert.deepEqual(page.criteria?.slice(1),[{field:'number',value:'560',match:'prefix'}])
    assert.deepEqual(queries[0]!.parameters,[120])
    const userQuery=queries.find(q=>q.sql.includes('from users where'))!
    assert.doesNotMatch(userQuery.sql,/\bpassword\b|\bsecret\b/)
    assert.deepEqual(userQuery.parameters,[64])
    const calls=queries.at(-1)!
    assert.match(calls.sql,/c.calldate>=\?/)
    assert.match(calls.sql,/and \(c.caller like \? or c.called like \?\)/)
    assert.deepEqual(calls.parameters,[41,'lab.example','lab.example',page.criteria![0]!.value,'560%','560%',31,30])
    event.filter_data='{"fdatefrom":"2026-02-01 14:01:00","fdateto":"2026-02-01 14:01:00"}'
    await nativeAuditCalls(db,admin,120,1)
    assert.match(queries.at(-1)!.sql,/c.calldate>=\? and c.calldate<=\?/)
    assert.deepEqual(queries.at(-1)!.parameters.slice(-4),['2026-02-01 14:01:00','2026-02-01 14:01:00',31,0])
    author.can_cdr=0
    assert.deepEqual(await nativeAuditCalls(db,admin,120,1),{rows:[],more:false,unavailable:'author'})
    event.uid=0
    assert.equal((await nativeAuditCalls(db,admin,120,1)).unavailable,'author')
    event.filter_data='{"fsipresponse":200,"unknown":12}'
    assert.equal((await nativeAuditCalls(db,admin,120,1)).unavailable,'filter')
    assert.equal(queries.filter(q=>q.sql.includes('from cdr c')).length,2)
  } finally {await db.destroy()}
})

test('domains, durations, PDD, ringing, sensors and the hang-up side are read as the stock filter form stores them',()=>{
  // Stored by the report form of GUI 2026.9.2, domains replaced.
  const saved='{"fcaller_domain":"anonymous.invalid,pbx.example.org","fcalled_domain":"sip.example.net","fcallerd_domain_type":1,"fsensor_id":"1,2",'+
    '"fdurationgt":"1","fdurationlt":"100","fconnect_durationgt":"2","fconnect_durationlt":"50","fpddgt":"0.1","fpddlt":"30","fringinggt":"1","fringinglt":"60",'+
    '"fwho_hangup":2,"frec_filter_sections":"numbers,ip_addresses,identifiers,domains,sensor,duration,call_termination"}'
  assert.deepEqual(auditCriteria(saved),[
    {field:'callerDomain',value:'anonymous.invalid,pbx.example.org',match:'exact'},{field:'calledDomain',value:'sip.example.net',match:'exact'},
    {field:'duration',value:'1',match:'atLeast'},{field:'duration',value:'100',match:'below'},
    {field:'connectDuration',value:'2',match:'atLeast'},{field:'connectDuration',value:'50',match:'below'},
    {field:'pdd',value:'0.1',match:'atLeast'},{field:'pdd',value:'30',match:'below'},
    {field:'ringing',value:'1',match:'atLeast'},{field:'ringing',value:'60',match:'below'},
    {field:'sensor',value:'1,2',match:'exact'},{field:'hangup',value:'callee',match:'exact'},
  ])
  assert.deepEqual(auditCriteria('{"fcaller_domain":"anonymous%,pbx.example.org","fcallerd_domain_type":0,"fdurationlt":"0.01","frec_filter_sections":"numbers,ip_addresses,identifiers,domains,duration"}'),
    [{field:'domain',value:'anonymous%,pbx.example.org',match:'exact'},{field:'duration',value:'0.01',match:'below'}])
  assert.deepEqual(auditCriteria('{"fsensor_id":2,"fwho_hangup":"1","fpddlt":0.5}'),
    [{field:'pdd',value:'0.5',match:'below'},{field:'sensor',value:'2',match:'exact'},{field:'hangup',value:'caller',match:'exact'}])
  // Without a side the original ignores the called domain. Such a filter is refused, never half applied.
  for(const raw of ['{"fcalled_domain":"sip.example.net"}','{"fcaller_domain":"a.example","fcalled_domain":"b.example","fcallerd_domain_type":0}',
    '{"fcaller_domain":"%","fcallerd_domain_type":0}','{"fcaller_domain":"a b","fcallerd_domain_type":0}','{"fcaller_domain":"a.example;b.example","fcallerd_domain_type":0}',
    '{"fdurationgt":"-1"}','{"fdurationgt":"1e3"}','{"fdurationgt":"1.2345"}','{"fdurationgt":null}','{"fpddlt":"abc"}',
    '{"fsensor_id":"-2"}','{"fsensor_id":"1,"}','{"fsensor_id":"70000"}','{"fsensor_id":[1]}','{"fwho_hangup":0}','{"fwho_hangup":3}',
    '{"fdurationgt":"1","fpbdgt":"1"}','{"fdurationgt":"1","fbye_code":2}'])
    assert.equal(auditCriteria(raw),null,raw)
  const db=new Kysely<Schema>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  const compiled=(raw:string)=>{ const q=sql`select 1 where ${sql.join(auditCriteria(raw)!.map(criterionSql),sql` and `)}`.compile(db); return [q.sql.replace('select 1 where ',''),q.parameters] }
  // "gt" includes the value and "lt" excludes it. Ringing is the call without its connected part.
  assert.deepEqual(compiled('{"fdurationgt":"5","fdurationlt":"40","fconnect_durationgt":"6.871","fpddlt":"1","fringinggt":"0.5"}'),
    ['c.duration>=? and c.duration<? and c.connect_duration>=? and c.progress_time<? and (c.duration-coalesce(c.connect_duration,0))>=?',[5,40,6.871,1,0.5]])
  assert.deepEqual(compiled('{"fcaller_domain":"anonymous%, pbx.example.org","fcallerd_domain_type":0}'),
    ['((c.caller_domain like ? or c.caller_domain like ?) or (c.called_domain like ? or c.called_domain like ?))',
      ['anonymous%','pbx.example.org','anonymous%','pbx.example.org']])
  assert.deepEqual(compiled('{"fcalled_domain":"sip.example.net","fcallerd_domain_type":1,"fsensor_id":"1,2","fwho_hangup":2}'),
    ['(c.called_domain like ?) and c.id_sensor in (?, ?) and c.whohanged=?',['sip.example.net',1,2,'callee']])
})
