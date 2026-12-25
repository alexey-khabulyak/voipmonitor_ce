import test from 'node:test'
import assert from 'node:assert/strict'
import { auditFilters, auditPageSize } from '../shared/audit.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { auditHttpEvent, auditRoute, auditTarget, deletedTarget } from '../server/utils/audit-policy.ts'

const ip = '192.0.2.1'
const user = { id: 'ade21e11-5412-4566-a9c0-db31fd2449b5', name: 'Test_A', grants: [], pending: false }
const sample = auditHttpEvent({ action: 'pcap', object: 'calls', target: '123' }, user, ip, 200)!

test('audit records only explicit action metadata, never request secrets, spoofed login names or filter values', () => {
  const hidden = { name:'guess', password:'private', id:'Basic credentials', dtmfSequence:'991122',
    caller:'555', text:'SIP/2.0', code:'secret', query:'audio bytes' }
  const route = auditRoute('/api/auth','POST',hidden,false)
  const login = auditHttpEvent(route,null,ip,401)!
  assert.deepEqual(login, { actor:'', username:'', action:'login', object:'auth', target:'', ip, result:'denied', status:401 })
  const media = auditRoute('/api/calls/123/pcap','GET',hidden,false)
  assert.deepEqual(auditHttpEvent(media,user,ip,200),sample)
  const msg = auditRoute('/api/messages/file','GET',hidden,false)
  assert.equal(msg.target,'')
  const digits = auditRoute('/api/calls','GET',hidden,true)
  assert.equal(digits.action,'dtmfSearch')
  const reveal = auditRoute('/api/calls/123/dtmf-digits','POST',hidden,false)
  assert.deepEqual(auditHttpEvent(reveal,user,ip,200),{...sample,action:'dtmfDigits'})
  assert.equal(auditHttpEvent(reveal,user,ip,403)?.result,'denied')
  const text = JSON.stringify([login, media, msg, digits, reveal])
  for (const secret of Object.values(hidden)) assert.ok(!text.includes(secret))
  assert.equal(auditTarget('x'.repeat(1000)),'')
  assert.equal(auditTarget(user.id), user.id)
  assert.equal(auditTarget('sensitive\n42'),'')
})

test('normal background requests stay quiet and denied, interrupted and failed responses are distinguishable', () => {
  assert.deepEqual(apiRights('/api/audit','GET',{}),null)
  for (const route of ['/api/calls','/api/registrations','/api/auth','/api/alerts','/api/audit']) {
    const meta = auditRoute(route,'GET',{},false)
    assert.equal(auditHttpEvent(meta,user,ip,200),undefined)
    assert.equal(auditHttpEvent(meta,user,ip,403)?.result,'denied')
  }
  const record = auditRoute('/api/calls/17/record','GET',{},false)
  assert.equal(auditHttpEvent({ ...record, outsideScope:true },user,ip,404)?.result,'denied')
  assert.equal(auditHttpEvent(record,user,ip,404),undefined)
  const preview = auditRoute('/api/calls/17/record','GET',{ report:'1', date:'private', caller:'private' },false)
  assert.deepEqual(preview,{ action:'report', object:'calls', target:'17' })
  assert.equal(auditHttpEvent(preview,user,ip,200)?.result,'ok')
  assert.equal(auditHttpEvent(preview,user,ip,403)?.result,'denied')
  const audio = '/api/calls/17/audio'
  assert.equal(auditRoute(audio,'GET',{},false).action,'play')
  assert.equal(auditRoute(audio,'GET',{ download:'1' },false).action,'wav')
  assert.equal(auditRoute('/api/calls/17/dtmf','GET',{},false).action,'dtmf')
  assert.equal(auditRoute('/api/calls/17/notes','POST',{},false).action,'note')
  assert.equal(auditRoute('/api/calls/export','POST',{},false).action,'export')
  const sensors = auditRoute('/api/sensors','PUT',{},false)
  assert.equal(auditHttpEvent(sensors,user,ip,null)?.result,'interrupted')
  assert.equal(auditHttpEvent(sensors,user,ip,409)?.result,'failed')
  assert.equal(auditHttpEvent(sensors,user,ip,403)?.result,'denied')
  assert.equal(auditHttpEvent(sensors,user,ip,204)?.result,'ok')
})

test('a CDR deletion is recorded with the record ID, or the count and lowest ID of a batch', () => {
  assert.equal(deletedTarget([{ ID: '42' }]), '42')
  assert.equal(deletedTarget([{ ID: '18446744073709551615' }, { ID: '7' }, { ID: 90 }]), '3-7')
  assert.equal(deletedTarget([]), '')
})
