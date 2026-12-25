import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeUpdate, type NativeDirectory, type NativeEntry, type RemovalPlan } from '../shared/nativeAccess.ts'
import { checkedTarget, knownLinks, transferRecipient } from '../server/utils/native-removal.ts'

const revision='1'.repeat(64)
const preview={action:'prepareDelete',kind:'user',id:7,revision} as const
const commit={...preview,action:'delete',confirmation:'2'.repeat(64)}
const entry=(id:number,extra:Partial<NativeEntry>={})=>({id,name:'name'+id,group:null,enabled:true,...extra} as NativeEntry)
const directory={
  users:[entry(7),entry(8),entry(9,{enabled:false}),entry(10,{protected:true}),
    entry(11,{administrator:true}),entry(12,{group:3}),entry(13,{name:'Admin'})],
  groups:[entry(3,{enabled:false}),entry(4,{administrator:true})],rights:{user:{remove:true},group:{remove:false}},
} as NativeDirectory
const plan={kind:'user',id:7,alerts:['alert'],reports:[],transfer:true,erase:false} as RemovalPlan

test('preview and deletion require different strict payloads and an explicit confirmation',()=>{
  for(const payload of [preview,commit,{...commit,reassign:8},{...commit,disposition:'erase'}])
    assert.ok(nativeUpdate.safeParse(payload).success)
  for(const payload of [{...preview,confirmation:commit.confirmation},{...commit,confirmation:undefined},
    {...commit,id:0},{...commit,disposition:'other'},{...commit,reassign:8,disposition:'unassign'},
    {...commit,ids:[7,8]},{...commit,revision:'old'}]) assert.ok(!nativeUpdate.safeParse(payload).success)
})
test('profile removal rejects self, the built-in admin, protected, missing and unprivileged targets',()=>{
  assert.equal(checkedTarget(directory,'gui:1',preview).id,7)
  assert.throws(()=>checkedTarget(directory,'gui:7',preview),{statusCode:403})
  // Another administrator is removed like any user, as in the stock GUI.
  assert.equal(checkedTarget(directory,'gui:1',{...preview,id:11}).id,11)
  assert.throws(()=>checkedTarget(directory,'gui:11',{...preview,id:11}),{statusCode:403})
  for(const id of [10,13,14]) assert.throws(()=>checkedTarget(directory,'gui:1',{...preview,id}),{statusCode:403})
  assert.throws(()=>checkedTarget(directory,'gui:1',{...preview,kind:'group',id:3}),{statusCode:403})
  const groups={...directory,rights:{user:{remove:true},group:{remove:true}}} as NativeDirectory
  assert.equal(checkedTarget(groups,'gui:1',{...preview,kind:'group',id:3}).id,3)
  assert.throws(()=>checkedTarget(groups,'gui:1',{...preview,kind:'group',id:4}),{statusCode:403})
})
test('ownership changes require an eligible recipient or explicit supported disposition',()=>{
  assert.equal(transferRecipient(directory,plan,8)?.id,8)
  for(const id of [undefined,7,9,10,12,77]) assert.throws(()=>transferRecipient(directory,plan,id),{statusCode:409})
  assert.throws(()=>transferRecipient(directory,plan,undefined,'erase'),{statusCode:409})
  assert.throws(()=>transferRecipient(directory,{...plan,transfer:false},undefined,'unassign'),{statusCode:409})
  assert.throws(()=>transferRecipient(directory,{...plan,alerts:[]},8),{statusCode:409})
  assert.equal(transferRecipient(directory,plan,undefined,'unassign'),undefined)
  assert.equal(transferRecipient(directory,{...plan,erase:true},undefined,'erase'),undefined)
})
test('missing, duplicate, foreign or changed group dependencies never enable cascade deletion',()=>{
  const keys=['users','user_groups','groups_sensors','alerts_users_groups','daily_reports_users_groups']
    .map((child,i)=>({child,col:i<2?'id_group':'group_id',fkRule:i?'CASCADE':'RESTRICT',parentCol:'id',childSchema:'db',currentSchema:'db'}))
  assert.ok(knownLinks('group',keys))
  assert.ok(!knownLinks('user',keys))
  for(const links of [keys.slice(1),[...keys,keys[0]!],[{...keys[0]!,fkRule:'CASCADE'},...keys.slice(1)],
    [{...keys[0]!,childSchema:'elsewhere'},...keys.slice(1)]]) assert.ok(!knownLinks('group',links))
})
