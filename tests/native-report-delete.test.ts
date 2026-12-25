import assert from 'node:assert/strict'
import test from 'node:test'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { Identity } from '../shared/access.ts'
import { reportDelete } from '../shared/nativeReports.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { nativeReportDelete } from '../server/utils/native-report-delete.ts'

const path='/api/native-report-delete'
const actor={id:'gui:7',provider:'voipmonitor',grants:[],nativeActions:{
  reportDefinitions:true,sentReports:true,
}} as unknown as Identity

function fixture(sent:number[], available=true) {
  const queries:string[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    log:event=>queries.push(event.query.sql),
    plugins:[{
      transformQuery:({node})=>node,
      transformResult:async()=>{
        const sql=queries.at(-1)!
        if (sql.startsWith('select 1 where')) return {rows:available?[{}]:[]}
        if (sql.startsWith('select r.*')) return {rows:[{descr:'Summary',id:10}]}
        if (sql.startsWith('select id from daily_reports_sended')) return {rows:sent.map(id=>({id}))}
        return {rows:[],numAffectedRows:sql.startsWith('delete r')?1n:BigInt(sent.length)}
      },
    }],
  })
  return {db,queries,writes:()=>queries.filter(q=>q.startsWith('delete'))}
}

test('deleting a report requires an explicit version, delivery count and native editor',async()=>{
  for (const deliveries of [-1,0.5,'1',undefined]) assert.equal(reportDelete.safeParse({revision:'c'.repeat(64),deliveries}).success,false)
  assert.equal(reportDelete.safeParse({revision:'c'.repeat(64),deliveries:0,force:true}).success,false)
  for(const method of ['GET','POST']) {
    assert.deepEqual(apiRights(path,method,{},false,false,actor),[])
    for (const change of [{provider:undefined},{pending:true},{numberMask:{}},{nativeActions:{sentReports:true}}]) {
      const user={...actor,...change} as Identity
      assert.equal(apiRights(path,method,{},false,false,user),null)
      await assert.rejects(nativeReportDelete(null as never,user,10),{statusCode:403})
    }
  }
  assert.equal(apiRights(path,'DELETE',{},false,false,actor),null)
})

test('incomplete foreign keys and hidden delivery history block deletion',async()=>{
  const missing=fixture([],false)
  await assert.rejects(nativeReportDelete(missing.db,actor,10),{statusCode:403})
  assert.equal(missing.queries.length,1)
  const hidden=fixture([22])
  await assert.rejects(nativeReportDelete(hidden.db,{...actor,nativeActions:{...actor.nativeActions!,sentReports:undefined}},10),{statusCode:403})
  assert.deepEqual(hidden.writes(),[])
})

test('confirmation binds the set of deliveries, not just its size',async()=>{
  const sent=[22]
  const {db,queries,writes}=fixture(sent)
  const preview=await nativeReportDelete(db,actor,10)
  assert.ok('revision' in preview)
  const confirmation=reportDelete.parse({revision:preview.revision,deliveries:1})
  assert.deepEqual(writes(),[])
  sent[0]=23
  await assert.rejects(nativeReportDelete(db,actor,10,confirmation),{statusCode:409})
  sent[0]=22
  await assert.rejects(nativeReportDelete(db,actor,10,{...confirmation,deliveries:0}),{statusCode:409})
  assert.deepEqual(writes(),[])
  await nativeReportDelete(db,actor,10,confirmation)
  assert.equal(writes().length,4)
  assert.match(writes().at(-1)!,/delete r from daily_reports.*[\s\S]*r\.disable=1/)
  assert.ok(queries.some(sql=>sql.includes('order by id lock in share mode')))
  assert.ok(!queries.some(sql=>sql.includes('select * from daily_reports_sended')))
})
