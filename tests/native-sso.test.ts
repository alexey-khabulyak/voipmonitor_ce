import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { emailOwner, externalUser } from '../server/utils/native-sso.ts'
import { nativeEntries } from '../server/utils/native-access.ts'

test('SSO is opt-in and accepts a single identity from the configured provider only',()=>{
  const dir=mkdtempSync(join(tmpdir(),'voipui-sso-'))
  try {
    const file=join(dir,'sso.json'),token=randomBytes(32).toString('hex')
    const check=(value:string)=>externalUser('127.0.0.1','192.0.2.1',value,file)
    const header=token+' test'
    assert.equal(check(header),undefined)
    writeFileSync(file,JSON.stringify({provider:'remote',token}),{mode:0o600})
    assert.equal(externalUser('', '192.0.2.1',header,file),undefined)
    assert.equal(externalUser('127.0.0.1','',header,file),undefined)
    assert.deepEqual(check(header),{provider:'remote',subject:'test'})
    for(const input of ['test',header+', '+header,header+' other',token+'  test','0'.repeat(64)+' test'])
      assert.equal(check(input),undefined)
    writeFileSync(file,JSON.stringify({provider:'google',token}))
    assert.equal(check(header),undefined)
    assert.deepEqual(check(header+'@example.org'),{provider:'google',subject:'test@example.org'})
    writeFileSync(file,'{}')
    assert.equal(check(header),undefined)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('only an exact and unique Secure users alias maps to an account',()=>{
  const row={username:'someone',aliases:'a@example.org, b@example.org\r\nc@example.org'}
  assert.equal(emailOwner([row],'c@example.org'),'someone')
  assert.equal(emailOwner([row],'b@example.org'),'someone')
  assert.equal(emailOwner([row],'B@example.org'),undefined)
  assert.equal(emailOwner([row],'other@example.org'),undefined)
  assert.equal(emailOwner([row,{...row,username:'other'}],'a@example.org'),undefined)
})

test('native directory shows factor status but never exports secrets or SSO aliases',()=>{
  const rows=nativeEntries([{id:1,hasOtp:0,req_2fa:1},{id:2,hasOtp:'1',req_2fa:0},
    {id:3,hasOtp:'1',req_2fa:1,secret:'test-only',gsign_emails:'test@example.org',is_shib_default:1}],true,new Set())
  assert.deepEqual(rows.map(row=>row.factor),['required','enrolled','both'])
  assert.deepEqual(rows[2]?.signIn,['Google','REMOTE_USER'])
  // The 2FA requirement and key are edited in the user form. External sign-in settings keep the row read-only.
  assert.deepEqual(rows.map(row=>row.protected),[false,false,true])
  assert.doesNotMatch(JSON.stringify(rows),/test-only|test@example.org|hasOtp|secret/)
})
