import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { createOidc, oidcLifetime } from '../server/utils/native-oidc.ts'

const ip='192.0.2.3', host='ui.example.org'
const google={clientId:'example.apps.googleusercontent.com',clientSecret:'test-only'}
const tenant='12345678-abcd-4567-abcd-000000000001'
const object='12345678-1234-4567-abcd-000000000002'
const address='reader@example.org'
const microsoft={clientId:'12345678-abcd-4567-abcd-000000000003',clientSecret:'test-only',tenant,objects:{[object]:address}}
const settings={google,microsoft}
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url')
type Provider=keyof typeof settings

async function challenge(provider:Provider) {
  const oidc=createOidc(host,settings)
  const {url,browser}=await oidc.start(provider,ip)
  const auth=new URL(url), params=auth.searchParams
  const path='/auth/'+provider+'?code=test-code&state='+params.get('state')
  assert.equal(auth.origin,provider==='google'?'https://accounts.google.com':'https://login.microsoftonline.com')
  assert.equal(params.get('redirect_uri'),'https://'+host+'/auth/'+provider)
  assert.equal(params.get('code_challenge_method'),'S256')
  assert.ok(params.get('nonce') && params.get('state') && !url.includes('test-only') && !url.includes(browser))
  return {oidc,params,browser,path,finish:()=>oidc.finish(provider,ip,browser,path)}
}

test('OIDC binds the code to a single browser, address, provider, callback path and deadline',async t=>{
  const {oidc,browser,path,finish}=await challenge('google')
  for (const [provider,client,cookie,url] of [
    ['google',ip,'different',path],['google','192.0.2.4',browser,path],['microsoft',ip,browser,path],
    ['google',ip,browser,path.replace('google','microsoft')],['google',ip,browser,path+'extra'],
  ] as const) await assert.rejects(oidc.finish(provider,client,cookie,url))
  await assert.rejects(oidc.finish('google',ip,browser,path+'&code=duplicate'))
  await assert.rejects(finish)
  const expired=await challenge('google')
  t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER)
  await assert.rejects(expired.finish,/Invalid response/)
  assert.equal(oidcLifetime,300)
  assert.throws(()=>createOidc(host+'/unexpected',settings))
  assert.throws(()=>createOidc(host,{microsoft:{...microsoft,tenant:'common'}}))
  assert.throws(()=>createOidc(host,{google:{...google,issuer:'https://other.example.org'}}))
})

test('direct login verifies signed tokens and PKCE without contacting a real provider',async t=>{
  let params:URLSearchParams
  let changes:Record<string,unknown>={}
  let corrupt=false
  const fetch=t.mock.method(globalThis,'fetch',async (input:string, init:RequestInit)=>{
    const endpoint=new URL(input)
    if (endpoint.pathname.endsWith('/keys') || endpoint.pathname.endsWith('/certs')) {
      return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'}]})
    }
    const ms=endpoint.hostname==='login.microsoftonline.com'
    assert.equal(endpoint.href,ms?'https://login.microsoftonline.com/'+tenant+'/oauth2/v2.0/token':'https://oauth2.googleapis.com/token')
    const body=new URLSearchParams(String(init.body))
    assert.equal(body.get('client_secret'),'test-only')
    assert.equal(body.get('redirect_uri'),params.get('redirect_uri'))
    assert.equal(body.get('code'),'test-code')
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),params.get('code_challenge'))
    const now=Math.floor(Date.now()/1000)
    const claims={iss:ms?'https://login.microsoftonline.com/'+tenant+'/v2.0':'https://accounts.google.com',
      sub:'fixture',nonce:params.get('nonce'),iat:now,exp:now+60,aud:params.get('client_id'),
      ...(ms?{oid:object,tid:tenant,email:'ignored@example.org'}:{email:address,email_verified:true,hd:'example.org'}),...changes}
    const data=encode({alg:'RS256',kid:'test-key'})+'.'+encode(claims)
    const signature=sign('sha256',Buffer.from(data),privateKey)
    if(corrupt) signature[0]=signature[0]! ^ 1
    return Response.json({token_type:'Bearer',access_token:'test',id_token:data+'.'+signature.toString('base64url')})
  })
  for(const provider of ['google','microsoft'] as const) {
    changes={}
    const check=await challenge(provider)
    params=check.params
    const user=await check.finish()
    assert.equal(user.provider,provider)
    assert.equal(user.subject,address)
    assert.ok(user.expires && user.expires>Date.now())
    const count=fetch.mock.callCount()
    await assert.rejects(check.finish)
    assert.equal(fetch.mock.callCount(),count)
  }
  for(const invalid of [{email_verified:false},{hd:undefined},{nonce:'wrong'},{iss:'https://example.org'},
      {aud:'wrong'},{exp:1},{tid:'other'},{oid:tenant},{}]) {
    const check=await challenge('tid' in invalid || 'oid' in invalid ? 'microsoft':'google')
    changes=invalid
    corrupt=Object.keys(invalid).length===0
    params=check.params
    await assert.rejects(check.finish)
  }
})
