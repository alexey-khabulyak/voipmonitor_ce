import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedFlow, mayShare } from '../server/utils/share-store.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { SipFlow } from '../shared/sipFlow.ts'

test('sharing is unavailable to restricted users and only safe SIP fields reach the reader',()=>{
  assert.deepEqual(apiRights('/api/shared-call','POST',{}),[])
  assert.equal(apiRights('/api/shared-call','GET',{}),null)
  assert.equal(apiRights('/api/shares','POST',{},true),null)
  assert.equal(apiRights('/api/shares','POST',{},false,true),null)
  assert.ok(!mayShare({id:'a',name:'a',pending:false,grants:['calls','details','sip']}))
  assert.ok(!mayShare({id:'a',name:'a',pending:false,grants:['calls','details','sip','share'],
    scopes:[{sensors:'1',ips:'',numbers:'',proxy:false,combine:'all'}]}))
  const flow={messages:[{time:123,method:'INVITE',from:'10.0.0.1:5060',to:'10.0.0.2:5060',code:null,
    headers:'secret',label:'secret',sdp:'secret',transport:'UDP'}]} as unknown as SipFlow
  const result=sharedFlow(flow,true)
  assert.equal(result.messages[0]?.from,'IP 1')
  assert.doesNotMatch(JSON.stringify(result),/secret|10\.0\.0|5060/)
})
