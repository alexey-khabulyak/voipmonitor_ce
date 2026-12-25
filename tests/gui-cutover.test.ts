import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, MysqlDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { callSource } from '../server/utils/cdr-query.ts'
import { callRows } from '../server/utils/journal.ts'
import { inspectCutover, journalProbe, requiredReads } from './gui-cutover.integration.ts'

const grants=Object.entries(requiredReads).flatMap(([source,cols])=>cols.map(col=>({
  source,col,actions:'select',engine:'InnoDB',
})))
grants.push({source:'cdr_next',col:'fbasename',actions:'select',engine:'InnoDB'})
const counts={profiles:3,enabled:3,admins:1,readers:2,factor:0,defaults:0,missingGroup:0,audit:0,lockout:0,expiry:0,firstLogin:0}

function inspect(fields=grants, overrides:Partial<typeof counts>={}, present=1, policies=0, probe?:(sql:string)=>void) {
  return inspectCutover(async (sql,params)=>{
    assert.match(sql,/^select /i)
    if(sql.includes('information_schema.columns')) {
      assert.ok(sql.includes('table_schema=database()'))
      assert.ok(params?.includes('users') && params.includes('cdr'))
      return fields
    }
    if(sql.endsWith('limit 0')) {
      probe?.(sql)
      return []
    }
    if(sql.includes('from cdr')) return [{present}]
    if(sql.startsWith('select 1 from users_settings')) return Array.from({length:policies},()=>({}))
    if(sql.includes('as firstLogin')) {
      assert.match(sql,/not exists\(select 1 from users_history h where h.user_id=u.id and h.time is not null\)/)
      return [{firstLogin:overrides.firstLogin??0}]
    }
    assert.match(sql,/count\(\*\) profiles/)
    return [{...counts,...overrides,unexpected:'private'}]
  })
}

test('cutover probes the unmasked base journal with the same joins and projection as the server',async()=>{
  const db=new Kysely<Schema>({dialect:new MysqlDialect({pool:async()=>{throw Error('compile only')}})})
  const normalize=(s:string)=>s.replaceAll('`','').replace(/\s+/g,' ')
  for (const custom of [false,true]) {
    const id=custom?'n.custom_header__Call-ID':'n.fbasename'
    const query=callRows(callSource(db),undefined,undefined,id).limit(0).compile()
    assert.deepEqual(query.parameters,[0])
    assert.equal(normalize(journalProbe(custom)),normalize(query.sql).replace(/limit \?$/,'limit 0'))
    const fields=custom ? [...grants,{source:'cdr_next',col:'custom_header__call-id',actions:'select',engine:'InnoDB'}] : grants
    const probes:string[]=[]
    assert.deepEqual((await inspect(fields,{},1,0,s=>probes.push(s))).issues,[])
    assert.deepEqual(probes,[journalProbe(custom)])
  }
})


test('clean installation requires both stock user and group sensor references',async()=>{
  const fields=grants.filter(f=>f.source!=='sensors'||f.col!=='id')
    .map(f=>({...f,keyType:f.source==='sensors'?'PRI':''}))
  const check=(bound:boolean)=>inspectCutover(async sql=>{
    assert.match(sql,/^select /i)
    if(sql.includes('information_schema.columns')) return fields
    if(sql.includes('information_schema.key_column_usage')) return bound?[{source:'users_sensors'},{source:'groups_sensors'}]:[]
    if(sql.includes('select exists')) return [{present:0}]
    if(sql.includes('count(*) profiles')) return [counts]
    return []
  })
  assert.deepEqual((await check(true)).issues,['No CDR'])
  assert.ok((await check(false)).issues.includes('Missing stock sensor bindings'))
})
test('an existing CDR cannot hide denied journal columns, dictionaries or query errors',async()=>{
  for (const col of ['ua','lastSIPresponse','cdr_ID','fbasename','progress_time','a_ua_id']) {
    const result=await inspect(grants.filter(f=>f.col!==col))
    assert.ok(result.calls && result.summary?.admins)
    assert.ok(result.issues.some(issue=>issue.includes(col)))
  }
  const noDictionary=await inspect(grants.filter(f=>f.source!=='cdr_ua'))
  assert.ok(noDictionary.issues.includes('cdr_ua needs SELECT or is unavailable'))
  const denied=await inspect(grants,{},1,0,()=>{throw Object.assign(Error(),{code:'ER_COLUMNACCESS_DENIED_ERROR'})})
  assert.ok(denied.issues.some(issue=>issue.includes('ER_COLUMNACCESS_DENIED_ERROR')))
  await assert.rejects(inspect(grants,{},1,0,()=>{throw Error('offline')}),/offline/)
})

test('cutover distinguishes invisible GUI tables, column grants and empty data',async()=>{
  const sensor=await inspect(grants.filter(f=>f.source==='cdr'))
  assert.equal(sensor.calls,true)
  assert.equal(sensor.summary,null)
  assert.ok(sensor.issues.includes('users needs SELECT or is unavailable'))
  const limited=await inspect(grants.filter(f=>f.col!=='secret'))
  assert.ok(limited.issues.includes('users.secret needs SELECT or is unavailable'))
  assert.equal(limited.summary,null)
  const empty=await inspect(grants,{profiles:0,enabled:0,admins:0,readers:0},0)
  assert.deepEqual(empty.issues,['No CDR','No GUI profiles'])
  const missing=await inspect(grants.filter(f=>f.source!=='cdr'))
  assert.equal(missing.calls,null)
  assert.equal(missing.summary?.profiles,3)
})

test('cutover counts candidates without returning arbitrary query data',async()=>{
  assert.deepEqual(await inspect(),{calls:true,summary:counts,issues:[]})
  const blocked=await inspect(grants,{factor:1,defaults:1,missingGroup:1,admins:0,readers:0},1,2)
  assert.deepEqual(blocked.issues,['Ambiguous global login policy','No direct administrator candidate',
    // Required 2FA without a key is set up at the first sign-in and is no obstacle.
    'No CDR reader candidate','Unsupported default external profiles','Missing primary group'])
  await assert.rejects(inspect(grants,{profiles:NaN}),/Invalid count/)
})

test('password lifetime requires the six insert grants only for a first login without history',async()=>{
  const history=['user_id','type','time','addr','user_agent','bad_login_reason'].map(col=>({
    source:'users_history',col,actions:'select',engine:'InnoDB',
  }))
  const policy={expiry:1,firstLogin:1}
  const unknown=await inspect(grants,policy)
  assert.equal(unknown.summary?.firstLogin,null)
  assert.ok(unknown.issues.some(s=>s.includes('users_history needs SELECT')))
  const readOnly=[...grants,...history]
  assert.deepEqual((await inspect(readOnly,{expiry:1})).issues,[])
  const blocked=await inspect(readOnly,policy)
  assert.equal(blocked.summary?.firstLogin,1)
  assert.deepEqual(blocked.issues,['users_history needs INSERT on InnoDB or is unavailable'])
  for (const {col} of history) {
    const partial=history.map(f=>f.col===col?f:{...f,actions:'select,insert'})
    assert.ok((await inspect([...grants,...partial],policy)).issues.some(s=>s.includes(col+' needs INSERT')))
  }
  const writable=history.map(f=>({...f,actions:'select,insert'}))
  assert.deepEqual((await inspect([...grants,...writable],policy)).issues,[])
  await assert.rejects(inspect(readOnly,{expiry:1,firstLogin:2}),/Invalid first login count/)
})

test('cutover only requires audit and lockout grants for profiles using them',async()=>{
  const policies={audit:1,lockout:1,expiry:1}
  const missing=await inspect(grants,policies)
  assert.ok(missing.issues.some(s=>s.includes('audit_log needs INSERT')))
  assert.ok(missing.issues.some(s=>s.includes('users needs UPDATE')))
  assert.ok(missing.issues.some(s=>s.includes('users_history needs INSERT')))
  const columns=(source:string,cols:string,actions:string)=>cols.split(' ').map(col=>({source,col,actions,engine:'InnoDB'}))
  const allowed=[...grants,
    ...columns('users','blocked blocked_reason','update'),
    ...columns('users_history','user_id time type addr user_agent bad_login_reason reason','select,insert'),
    ...columns('users_history','repeat_counter','select,update'),
    ...columns('audit_log','at uid user_name activity reason cdr_id','insert')]
  assert.deepEqual((await inspect(allowed,policies)).issues,[])
  const restricted=allowed.filter(f=>f.col!=='repeat_counter')
  assert.ok((await inspect(restricted,policies)).issues.some(s=>s.includes('repeat_counter')))
})
