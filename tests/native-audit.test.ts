import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { ServerIdentity } from '../server/utils/unrestricted.ts'
import { nativeAuditCallsQuery, nativeAuditFilters, nativeActivities } from '../shared/nativeAudit.ts'
import { nativeAuditCalls, nativeAuditPage } from '../server/utils/native-audit.ts'
import { apiRights } from '../server/utils/permission-policy.ts'

const admin:ServerIdentity={id:'gui:8',name:'demo',pending:false,provider:'voipmonitor',grants:['users','groups','audit']}

test('audit requires a VoIPmonitor administrator',()=>{
  const rights=(path:string,method:string,actor:ServerIdentity)=>
    apiRights(path,method,{},!!actor.restricted,!!actor.numberMask,actor)
  assert.deepEqual(rights('/api/native-audit','GET',admin),['audit','users','groups'])
  assert.equal(rights('/api/audit','GET',admin),null)
  assert.equal(rights('/api/native-audit','PUT',admin),null)
  assert.equal(rights('/api/native-audit','GET',{...admin,restricted:true}),null)
  assert.equal(rights('/api/native-audit','GET',{...admin,provider:undefined}),null)
})

test('only the fields shown by the GUI are requested, with UTC bounds and literal search',async()=>{
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{
      transformQuery:({node})=>node,
      transformResult:async({result})=>queries.length===1 ? {rows:[{n:'0'}]} : result,
    }],
    log:e=>{queries.push(e.query)},
  })
  const filter=nativeAuditFilters.parse({page:'1',before:41,search:"test%_'",from:'0',to:1000})
  try {
    for(const override of [{provider:undefined},{restricted:true},{pending:true},{grants:['audit'] as const}]){
      await assert.rejects(nativeAuditPage(db,{...admin,...override} as ServerIdentity,filter),{statusCode:403})
    }
    assert.equal(queries.length,0)
    await nativeAuditPage(db,admin,filter)
    assert.equal(queries.length,2)
    for(const q of queries) {
      assert.doesNotMatch(q.sql,/filter_data|select \*|test%|audit_events/)
      assert.match(q.sql,/from audit_log where id <= \? and at >= \? and at < \?/)
      assert.deepEqual(q.parameters.slice(0,5),[41,'1970-01-01 00:00:00.000','1970-01-01 00:00:01.000',"test%_'","test%_'"])
    }
    assert.match(queries[1]!.sql,/order by at desc,id desc limit \? offset \?/)
  } finally {await db.destroy()}
})

test('linked calls require native admin, audit and CDR access and use only readable references',async()=>{
  const actor:ServerIdentity={...admin,grants:[...admin.grants,'calls','details'],nativeAuditLinks:{single:true,batch:true}}
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const row={ID:'18446744073709551615',calldate:'2026-02-01 14:01:00',caller:'1001',called:'1002'}
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>({rows:Array(31).fill(row)})}],
    log:e=>{queries.push(e.query)},
  })
  try {
    for(const override of [{provider:undefined},{restricted:true},{pending:true},{grants:admin.grants},
      {nativeAuditLinks:undefined},{nativeAuditLinks:{single:false,batch:false}},
      ...actor.grants.map(right=>({grants:actor.grants.filter(g=>g!==right)}))]){
      await assert.rejects(nativeAuditCalls(db,{...actor,...override},7,1),{statusCode:403})
    }
    assert.equal(queries.length,0)
    const page=await nativeAuditCalls(db,actor,7,2)
    assert.equal(page.more,true)
    assert.equal(page.rows.length,30)
    assert.equal(page.rows[0]!.ID,row.ID)
    assert.match(queries[0]!.sql,/union select distinct r.cdr_id from audit_log_relation_cdr/)
    assert.match(queries[0]!.sql,/join audit_log a on a.id=r.audit_log_id/)
    assert.match(queries[0]!.sql,/join cdr c on c.ID=linked.cdr_id/)
    assert.deepEqual(queries[0]!.parameters,[7,7,31,30])
    await nativeAuditCalls(db,{...actor,nativeAuditLinks:{single:true,batch:false}},9,1)
    assert.doesNotMatch(queries[1]!.sql,/audit_log_relation_cdr/)
    await nativeAuditCalls(db,{...actor,nativeAuditLinks:{single:false,batch:true}},9,1)
    assert.doesNotMatch(queries[2]!.sql,/select cdr_id from audit_log /)
    for(const q of queries) assert.doesNotMatch(q.sql,/filter_data|select \*|reason/)
  } finally {await db.destroy()}
  assert.deepEqual(nativeAuditCallsQuery.parse({id:'8'}),{id:8,page:1})
  for(const query of [{id:'0'},{id:'3',page:0},{id:'2147483648'},{id:'7',cdr_id:'12'},{id:'7',filter_data:'{}'}])
    assert.equal(nativeAuditCallsQuery.safeParse(query).success,false)
})

test('audit activity numbers match the original GUI and invalid ranges are rejected',()=>{
  assert.equal(nativeActivities[91],'Вход')
  assert.equal(nativeActivities[2],'Скачать PCAP')
  assert.equal(nativeActivities[999],undefined)
  for(const query of [{from:1000,to:1000},{page:-1},{before:2147483648},{search:'s'.repeat(129)},{uid:1}])
    assert.equal(nativeAuditFilters.safeParse(query).success,false)
})
