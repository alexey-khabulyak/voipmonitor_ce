import test from 'node:test'
import assert from 'node:assert/strict'
import type { Identity } from '../shared/access.ts'
import { columnSettings, defaultColumns } from '../app/utils/cdrColumns.ts'
import { liveColumns } from '../app/utils/liveList.ts'
import { preferenceScope, preferenceUpdate, preferenceValue } from '../server/utils/account-preferences.ts'
import { apiRights } from '../server/utils/permission-policy.ts'

const user:Identity={provider:'voipmonitor',id:'one',name:'test',pending:false,grants:['calls','directories','live']}
const masked:Identity={...user,numberMask:'hidden'}

test('personal language and timezone are independent of masking and rejected for pending users',()=>{
  assert.equal(preferenceScope({...user,pending:true},'timeZone'),null)
  for(const key of ['language','timeZone'] as const) {
    assert.deepEqual(preferenceScope(masked,key),preferenceScope(user,key))
    assert.equal(preferenceValue(user,key,'bad'),null)
  }
  for(const zone of ['UTC','Europe/Moscow','America/New_York']) assert.equal(preferenceValue(user,'timeZone',zone),zone)
  for(const lang of ['en','ru']) assert.equal(preferenceValue(user,'language',lang),lang)
  const update={account:user.id,masked:false,key:'language',value:'ru',revision:0}
  assert.ok(preferenceUpdate.safeParse(update).success)
  for(const invalid of [{key:'theme'},{revision:-1},{owner:'other'},{value:'a'.repeat(4097)}])
    assert.equal(preferenceUpdate.safeParse({...update,...invalid}).success,false)
  for(const verb of ['GET','PUT']) assert.deepEqual(apiRights('/api/preferences',verb,{},true,true),[])
  assert.equal(apiRights('/api/preferences','POST',{}),null)
})

test('personal layouts preserve order and widths, strip forbidden columns and reject damaged data',()=>{
  const cols=defaultColumns().reverse()
  cols[0]!.width=540
  cols[0]!.visible=true
  const raw=columnSettings(cols)
  assert.equal(preferenceValue(user,'cdrColumns',raw),raw)
  const restricted=preferenceValue({...user,grants:['calls']},'cdrColumns',raw)!
  assert.doesNotMatch(restricted,/direction/)
  assert.match(restricted,/540/)
  assert.doesNotMatch(preferenceValue(masked,'cdrColumns',raw)!,/direction|uaA|uaB|sipText/)
  const live=columnSettings(liveColumns())
  assert.equal(preferenceValue(user,'liveColumns',live),live)
  assert.doesNotMatch(preferenceValue(masked,'liveColumns',live)!,/callId/)
  for(const key of ['liveColumns','cdrColumns'] as const){
    assert.equal(preferenceScope({...user,grants:[]},key),null)
    assert.equal(preferenceScope(masked,key)?.masked,true)
    for(const invalid of ['[]','bad',raw.replace('540','900'),raw.replace('540','50,"extra":1'),raw.replaceAll('true','false')])
      assert.notEqual(preferenceValue(user,key,invalid),invalid)
  }
})
