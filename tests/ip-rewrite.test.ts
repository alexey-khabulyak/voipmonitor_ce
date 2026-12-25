import assert from 'node:assert/strict'
import test from 'node:test'
import { ipRewriter, rewriteData, rewriteChange, exportIpPolicy } from '../shared/ipRewrite.ts'

const rule={source:'192.0.2.0',sourcePrefix:24,target:'198.51.100.0',targetPrefix:24,note:'Test'}
const host={source:'192.0.2.5',sourcePrefix:32,target:'203.0.113.1',targetPrefix:32,note:''}
test('IPv4 rules require canonical networks, reject identity mappings and validate changes',()=>{
  assert.ok(rewriteData.safeParse(rule).success)
  for(const bad of [{source:'::1'},{target:'192.0.2.0'},{source:'192.0.2.7'},{target:'198.51.100.8'},
    {sourcePrefix:33},{targetPrefix:-1},{sourcePrefix:1.5},{note:'a\nb'},{extra:true}])
    assert.equal(rewriteData.safeParse({...rule,...bad}).success,false)
  assert.equal(rewriteChange.safeParse({revision:2,data:null}).success,false)
  for (const bad of [false,'raw',{revision:1},{},null,{revision:1,rows:[rule]}]) assert.equal(exportIpPolicy.safeParse(bad).success,false)
})

test('IPv4 rewrite uses one longest match, honours /0 and /32, hides misses and unchanged outputs',()=>{
  const rewrite=ipRewriter([rule,host,{...host,source:'203.0.113.1',target:'192.0.2.5'}])
  assert.equal(rewrite('192.0.2.5'),'203.0.113.1')
  assert.equal(rewrite('192.0.2.255'),'198.51.100.255')
  assert.equal(rewrite('192.0.2.0'),'198.51.100.0')
  for (const ip of ['192.0.3.0',null,'','1.2.3.4:5','::1']) assert.equal(rewrite(ip),'')
  const fallback={...host,source:'0.0.0.0',sourcePrefix:0}
  assert.ok(rewriteData.safeParse(fallback).success)
  const all=ipRewriter([fallback,rule])
  assert.equal(all('255.255.255.255'),host.target)
  assert.equal(all(host.target),'')
  assert.equal(all('192.0.2.7'),'198.51.100.7')
  assert.equal(ipRewriter([{...rule,targetPrefix:25}])('192.0.2.254'),'198.51.100.126')
  assert.equal(ipRewriter([{...rule,target:'198.51.0.0',targetPrefix:16}])('192.0.2.254'),'198.51.0.254')
})
