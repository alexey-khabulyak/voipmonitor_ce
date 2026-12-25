import assert from 'node:assert/strict'
import test from 'node:test'
import { captureColumns, captureRows, previewCapture, sameCaptureRows, supportedRule } from '../server/utils/capture-schema.ts'
import { captureChange, captureRule, captureRules, nativeRule } from '../shared/capture.ts'
import { availableRights, canVisit } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { auditRoute } from '../server/utils/audit-policy.ts'

const controls = { enabled:true, sip:null, rtp:2, wav:0, skip:null } as const
const ip = { ...controls, kind:'ip', direction:1, value:'192.0.2.0/24' } as const
const number = { ...controls, kind:'number', direction:2, value:'+101' } as const
const domain = { ...controls, kind:'domain', direction:0, value:'example.org' } as const
const header = { ...controls, kind:'header', header:'X-Rule', value:'demo', mode:'prefix' } as const

test('capture maps validated conditions to sensor columns, keeping inherit distinct from off', () => {
  const change = { action:'apply', revision:3, rules:[ip,number,domain,header] }
  assert.deepEqual(captureChange.parse(change),change)
  assert.deepEqual(nativeRule(ip,1), { ...controls, id:1, enabled:1, direction:1, ip:3221225984, mask:24 })
  assert.deepEqual(nativeRule(number,1), { ...controls, id:1, enabled:1, direction:2, prefix:'+101', fixed_len:0 })
  assert.deepEqual(nativeRule(domain,1), { ...controls, id:1, enabled:1, direction:0, domain:'example.org' })
  assert.deepEqual(nativeRule(header,1), { ...controls, id:1, enabled:1, header:'X-Rule', content:'demo',content_type:'prefix' })
  assert.deepEqual(nativeRule({ ...ip,value:'255.255.255.255' },2), { ...controls,id:2,enabled:1,direction:1,ip:4294967295,mask:32 })
  assert.ok(captureChange.safeParse({ action:'undo', revision:2 }).success)
  assert.ok(!captureChange.safeParse({ ...change, action:'reload' }).success)
})

test('capture rejects ambiguous active keys, unbounded patterns and bad networks', () => {
  for (const value of ['192.0.2.1/24','0.0.0.0/0','10.1','256.0.0.1','10.0.0.0/33','10.0.0.0/24/']) {
    assert.ok(!captureRule.safeParse({ ...ip,value }).success)
  }
  for (const invalid of [{ ...number,value:'10%' }, { ...domain,value:'*.example.org' },
    { ...header,header:'X:bad' },{ ...header,mode:'regexp' },{ ...header,value:'data\r\nX:1' },
    { ...ip,rtp:null,wav:null },{ ...ip,script:true },{ ...ip,direction:3 },{ ...ip,rtp:3 }])
    assert.ok(!captureRule.safeParse(invalid).success)
  assert.ok(!captureRules.safeParse([header,{ ...header, header:'x-rule',mode:'strict' }]).success)
  assert.ok(!captureRules.safeParse([number,{ ...number,direction:1 }]).success)
  assert.ok(captureRules.safeParse([number,{ ...number,enabled:false }]).success)
  assert.ok(!captureRules.safeParse(Array(101).fill({ ...number,enabled:false })).success)
})

test('native tables with only skip accept no recording or direction columns',()=>{
  const keys=['id','ip','mask','enabled']
  assert.deepEqual(captureColumns('ip',keys),[])
  const features={ip:captureColumns('ip',[...keys,'skip','script'])}
  assert.deepEqual(features.ip,['skip'])
  const rule={...ip,direction:0,rtp:null,wav:null,skip:1} as const
  assert.ok(supportedRule(rule,features))
  const rows=captureRows([rule],'ip',features)
  assert.deepEqual(rows,[{id:1,enabled:1,ip:3221225984,mask:24,skip:1}])
  assert.deepEqual(previewCapture('ip',rows[0]!),rule)
  assert.throws(()=>captureRows([ip],'ip',features))
  assert.throws(()=>captureRows([{...rule,direction:1}],'ip',features))
  assert.throws(()=>captureRows([rule],'ip',{}))
  assert.ok(sameCaptureRows([{...rows[0],script:null}],rows))
  for(const external of [{script:1},{id:2},{enabled:0},{ip:1}])
    assert.equal(sameCaptureRows([{...rows[0],...external}],rows),false)
  assert.equal(sameCaptureRows(rows,[]),false)
})

test('full native schemas round-trip recognized rules without exposing unknown fields',()=>{
  for(const rule of [ip,number,domain,header]){
    const raw=nativeRule(rule,1)
    const keys=captureColumns(rule.kind,Object.keys(raw))
    const result=captureRows([rule],rule.kind,{[rule.kind]:keys})
    assert.deepEqual(result,[raw])
    assert.deepEqual(previewCapture(rule.kind,{...raw,custom:'internal'}),rule)
    assert.equal(sameCaptureRows([{...raw,custom:'internal'}],result),false)
  }
  assert.equal(previewCapture('header',{...nativeRule(header,1),content_type:'regexp'}),undefined)
})

test('capture requires its own unscoped permission and audits writes', () => {
  for (const method of ['GET','PUT']) assert.deepEqual(apiRights('/api/capture',method,{}),['capture'])
  const user = { id:'test',name:'test',pending:false }
  assert.ok(!canVisit({ ...user,grants:['sensors','sniffer'] },'/capture'))
  assert.ok(canVisit({ ...user,grants:['capture'] },'/capture'))
  assert.ok(!availableRights({ sensors:'1',numbers:'',ips:'',combine:'all',proxy:false }).includes('capture'))
  assert.deepEqual(auditRoute('/api/capture','PUT',{},false),{ object:'capture',action:'rulesApply' })
})
