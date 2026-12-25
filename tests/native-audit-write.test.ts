import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { Identity } from '../shared/access.ts'
import { recordNativeActivity, nativeReason } from '../server/utils/native-audit-write.ts'
import { auditConditions, auditFilterRequest, nativeFilterData } from '../shared/nativeAuditFilter.ts'
import { issueAuditBatch, takeAuditBatch } from '../server/utils/native-audit-batch.ts'

const call={calldate:'2026-02-01 14:01:00.000',caller:'1111',called:'2222'}
const profile=(auditMode:0|1|2):Identity=>({
  id:'gui:8',name:'tester',pending:false,provider:'voipmonitor',grants:['calls','details','wav'],
  nativeActions:{auditMode,uploadPcap:false,fax:false,journals:'none',messageFile:false},
})

function fixture(fail=false){
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{
      transformQuery:({node})=>node,
      transformResult:async()=>{
        if(fail) throw Error('private SQL reason')
        return {rows:[],insertId:123n}
      },
    }],
    log:e=>{queries.push(e.query)},
  })
  return {db,queries}
}

test('CDR form logs a complete native filter or just the event, never partial or sensitive criteria',async()=>{
  for(const key of ['dtmfSequence','headerRule','callerGroup','rtpA','callIdRule'])
    assert.equal(auditConditions({caller:'123',[key]:'1234'}),null)
  for(const body of [{filters:{}},{filters:{sourcePort:'0'}},{filters:{fcaller:'1'}},
    {filters:null,uid:2},{filters:null,reason:'😀'},{filters:null,reason:'x'.repeat(513)}])
    assert.equal(auditFilterRequest.safeParse(body).success,false)
  assert.equal(nativeFilterData({caller:'12%'}),null)
  assert.equal(nativeFilterData(null),null)
  const {filters,reason}=auditFilterRequest.parse({filters:auditConditions({called:'+123',sourceIp:'192.0.2.1',
    destinationPort:'5060',sipCode:'200'}),reason:' Проверка '})
  const filterData=nativeFilterData(filters)
  assert.deepEqual(JSON.parse(filterData!),{fcalled:'+123',fcallerd_type:1,fcallerd_search_type:3,
    fsipcallerip:'192.0.2.1',fsipcallerdip_type:1,fsipcalledport:5060,fsipcallerdport_type:1,fsipresponse:200})
  const {db,queries}=fixture()
  try {
    await recordNativeActivity(db,profile(1),{activity:11,filterData,reason})
    assert.match(queries[0]!.sql,/filter_data/)
    assert.deepEqual(queries[0]!.parameters,[8,'tester','Проверка',filterData])
    await recordNativeActivity(db,profile(1),{activity:11,filterData:null})
    assert.deepEqual(queries[1]!.parameters,[8,'tester',11,null,null])
    await recordNativeActivity(db,{...profile(2),nativeAuditName:'Test only'},{activity:11,filterData,reason})
    assert.deepEqual(queries[2]!.parameters,[8,'tester','User Test only has set the cdr filter',filterData])
  } finally {await db.destroy()}
})

test('manual audit reasons are non-empty, bounded and representable in utf8mb3',()=>{
  const text='Причина №1 + 20%\nТест'
  assert.equal(nativeReason(encodeURIComponent(' '+text+' ')),text)
  assert.equal(nativeReason('a'.repeat(512)).length,512)
  for(const invalid of [undefined,'','%00x','%20%20','%GG','%EF','a'.repeat(513),encodeURIComponent('😀')])
    assert.throws(()=>nativeReason(invalid),{statusCode:400})
})

test('login, logout, capture and media use official codes and only the active user',async()=>{
  const {db,queries}=fixture()
  try {
    await recordNativeActivity(db,profile(0),{activity:1,id:'5',call})
    await recordNativeActivity(db,{...profile(2),provider:undefined},{activity:91})
    await assert.rejects(recordNativeActivity(db,profile(1),{activity:2,id:'5',call}),{statusCode:400})
    assert.equal(queries.length,0)
    for(const activity of [91,92,93,94,98] as const) {
      await recordNativeActivity(db,profile(1),{activity})
      assert.deepEqual(queries.at(-1)?.parameters,[8,'tester',activity,null,null])
    }
    await recordNativeActivity(db,profile(1),{activity:105,id:'17'})
    assert.deepEqual(queries.at(-1)?.parameters,[8,'tester',105,null,'17'])
    for(const activity of [1,2,3,4,95,96] as const) {
      const id='18446744073709551615'
      await recordNativeActivity(db,profile(1),{activity,id,call,reason:'approved%20reason'})
      assert.deepEqual(queries.at(-1)?.parameters,[8,'tester',activity,'approved reason',id])
      await recordNativeActivity(db,profile(2),{activity,id,call,reason:'ignored'})
      const verb={1:'downloaded audio from call',2:'downloaded pcap from call',3:'listened to call',4:'looked at the fax from call',
        95:'downloaded audio from call',96:'downloaded pcap from call'}
      assert.deepEqual(queries.at(-1)?.parameters,[8,'tester',activity,
        'User tester '+verb[activity]+': 2026-02-01 14:01:00.000 : 1111 -> 2222',id])
    }
    for(const q of queries) {
      assert.match(q.sql,/insert into audit_log .*utc_timestamp\(\)/s)
      assert.doesNotMatch(q.sql,/approved|tester|audit_events/)
    }
  } finally {await db.destroy()}
})

test('one batch row with separate CDR links only when there are multiple calls',async()=>{
  const {db,queries}=fixture()
  try {
    await recordNativeActivity(db,profile(1),{activity:5,format:'pcap',ids:['10'],reason:'test'})
    assert.equal(queries.length,1)
    assert.deepEqual(queries[0]!.parameters,[8,'tester',5,'test','10'])
    await recordNativeActivity(db,{...profile(2),nativeAuditName:'Test only'},{activity:5,format:'pcap',ids:['10','12']})
    assert.equal(queries.length,3)
    assert.deepEqual(queries[1]!.parameters,[8,'tester',5,'User Test only has used batch download - file format: pcap',null])
    assert.match(queries[2]!.sql,/insert into audit_log_relation_cdr/)
    assert.deepEqual(queries[2]!.parameters,['123','10','123','12'])
  } finally {await db.destroy()}
})

test('audit storage errors are sanitized',async()=>{
  const {db}=fixture(true)
  try {
    await assert.rejects(recordNativeActivity(db,profile(2),{activity:91}),{statusCode:503,message:'VoIPmonitor audit unavailable'})
  } finally {await db.destroy()}
})

test('a batch ticket is single use per file, session, action and composite CDR key',()=>{
  const calldate='2026-03-01 10:11:12'
  const token=issueAuditBatch('session',1,[{ID:'1',calldate},{ID:'2',calldate}])
  assert.equal(takeAuditBatch(token,'other',1,'1',calldate),false)
  assert.equal(takeAuditBatch(token,'session',2,'1',calldate),false)
  assert.equal(takeAuditBatch(token,'session',1,'1',calldate+'.01'),false)
  assert.equal(takeAuditBatch(token,'session',1,'3',calldate),false)
  assert.ok(takeAuditBatch(token,'session',1,'1',calldate))
  assert.equal(takeAuditBatch(token,'session',1,'1',calldate),false)
  assert.ok(takeAuditBatch(token,'session',1,'2',calldate))
  assert.equal(takeAuditBatch(token,'session',1,'2',calldate),false)
})
