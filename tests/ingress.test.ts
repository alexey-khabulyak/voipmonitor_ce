import assert from 'node:assert/strict'
import test from 'node:test'
import { allowedRequest, clientAddress } from '../server/utils/ingress.ts'

const direct = { trustedProxy:'', siteHost:'' }
const proxy = { trustedProxy:'127.0.0.1', siteHost:'web.example.org' }
const client = '192.0.2.14'
const headers = (data:Record<string,string>) => (key:string)=>data[key]

test('direct access validates the origin and uses the TCP client for HTTP and WebSocket',()=>{
  const host='192.0.2.12:3100'
  const request={host, origin:'http://'+host, 'x-real-ip':'127.0.0.1'}
  assert.equal(clientAddress(client,'',headers(request)),client)
  assert.equal(clientAddress('::ffff:'+client,'',headers(request)),client)
  assert.equal(allowedRequest(direct,client,headers({host})),true)
  assert.equal(allowedRequest(direct,client,headers({host}),true),false)
  for(const ws of [false,true]) {
    assert.equal(allowedRequest(direct,client,headers(request),ws),true)
    assert.equal(allowedRequest(direct,'',headers(request),ws),false)
    assert.equal(allowedRequest(direct,client,headers({...request,origin:'http://localhost:3100'}),ws),false)
    for(const host of ['other.example.org:3100','localhost@192.0.2.12','127.0.0.1:80000','127.0.0.1/path']) {
      assert.equal(allowedRequest(direct,client,headers({host,origin:'http://'+host}),ws),false)
    }
    const dns = 'web.example.org:3100'
    assert.equal(allowedRequest({...direct,siteHost:'web.example.org'},client,headers({host:dns,origin:'http://'+dns}),ws),true)
  }
})

test('only the configured HTTPS proxy can supply a client address',()=>{
  const request = {host:proxy.siteHost, origin:'https://'+proxy.siteHost, 'x-forwarded-proto':'https','x-real-ip':client}
  const peer = proxy.trustedProxy
  assert.equal(clientAddress(peer,peer,headers(request)),client)
  assert.equal(clientAddress(client,peer,headers(request)),'')
  for(const ws of [false,true]) {
    assert.equal(allowedRequest(proxy,peer,headers(request),ws),true)
    assert.equal(allowedRequest(proxy,client,headers(request),ws),false)
    assert.equal(allowedRequest(proxy,peer,headers({...request,'x-forwarded-proto':'http'}),ws),false)
    assert.equal(allowedRequest(proxy,peer,headers({...request,host:'localhost'}),ws),false)
  }
})
