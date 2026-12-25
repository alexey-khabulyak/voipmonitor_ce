import test from 'node:test'
import assert from 'node:assert/strict'
import type { PoolConnection } from 'mysql2/promise'
import { cdrChildren, removeCdr } from '../server/utils/delete-cdr.ts'
import { apiRights } from '../server/utils/permission-policy.ts'

const columns=['cdr','cdr_next','cdr_rtp'].flatMap(name=>['calldate',name==='cdr'?'id':'cdr_id']
  .map(col=>({name,col,engine:'InnoDB'})))

test('CDR deletion requires the dedicated unmasked and unrestricted POST grant',()=>{
  const path='/api/calls/delete'
  assert.deepEqual(apiRights(path,'POST',{}),['calls','details','deleteCdr'])
  assert.equal(apiRights(path,'POST',{},true),null)
  assert.equal(apiRights(path,'POST',{},false,true),null)
  assert.equal(apiRights(path,'GET',{}),null)
})
test('only known transactional child tables with composite keys are eligible',()=>{
  assert.deepEqual(cdrChildren(columns),['cdr_next','cdr_rtp'])
  assert.deepEqual(cdrChildren([...columns,{name:'cdr_note',engine:'InnoDB',col:'cdr_id'}]),['cdr_next','cdr_rtp'])
  assert.throws(()=>cdrChildren(columns.slice(1)))
  assert.throws(()=>cdrChildren([...columns,{name:'cdr_other',col:'cdr_id',engine:'InnoDB'}]))
  assert.throws(()=>cdrChildren(columns.map(c=>({...c,engine:'MyISAM'}))))
})
test('a stale key in a later chunk or a failed child delete rolls back the entire selection',async()=>{
  const keys=Array.from({length:101},(_,i)=>({ID:String(i+1),calldate:'2026-01-01 00:00:00'}))
  let rolledBack=0,fail=false
  const conn={
    async query(){return [columns]},
    async beginTransaction(){},
    async rollback(){rolledBack++},
    async commit(){assert.fail()},
    async execute(sql:string,params:string[]){
      assert.ok(sql.includes('calldate') && sql.includes('cast(? as unsigned)'))
      if(sql.startsWith('select')) return [params.length===200?keys.slice(0,100):[]]
      if(fail) throw Error('child failure')
      return [{affectedRows:100}]
    },
  } as unknown as PoolConnection
  const call = keys[0]!
  assert.equal(await removeCdr(conn,[call,{ ...call,calldate:call.calldate+'.000' }]),false)
  assert.equal(rolledBack,0)
  assert.equal(await removeCdr(conn,keys),false)
  fail=true
  await assert.rejects(removeCdr(conn,keys),/child failure/)
  assert.equal(rolledBack,2)
})
