// Run in a disposable Linux container with a voipui account.
import { mkdtempSync,writeFileSync,mkdirSync,readFileSync,symlinkSync,statSync,unlinkSync } from 'node:fs'
import assert from 'node:assert/strict'
import { dropMediaPrivileges } from '../ops/media/privileges.ts'
assert.equal(process.platform,'linux')
assert.equal(process.getuid?.(),0)
const folder=mkdtempSync('/tmp/voipui-')
const media=folder+'/2026-12-24/10/22/SIP'
mkdirSync(media,{recursive:true,mode:0o700})
writeFileSync(media+'/media.pcap','test',{mode:0o600})
symlinkSync('/dev/null',folder+'/link')
assert.throws(()=>dropMediaPrivileges(folder))
assert.equal(statSync(folder).uid,0)
unlinkSync(folder+'/link')
dropMediaPrivileges(folder)
assert.equal(process.getuid?.(),10077)
assert.equal(statSync(folder).mode&0o777,0o700)
assert.equal(readFileSync(media+'/media.pcap','utf8'),'test')
writeFileSync(folder+'/channel-order','ok',{mode:0o600})
console.log('PASS private worker handoff')
