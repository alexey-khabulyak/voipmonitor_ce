import { spoolPath } from '../server/utils/manager.ts'
import { isupCapture } from './ss7-fixture.ts'
import { capture } from '../ops/media/capture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { isupSequence,ss7Query } from '../shared/ss7.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
test('SS7 only exposes a read-only journal to unrestricted SS7 users',()=>{
  assert.deepEqual(apiRights('/api/ss7','GET',{}),['ss7'])
  assert.equal(apiRights('/api/ss7','POST',{}),null)
  assert.equal(apiRights('/api/ss7','GET',{},true),null)
  assert.equal(apiRights('/api/ss7','GET',{},false,true),null)
  assert.equal(ss7Query.parse({cic:'0'}).cic,0)
  assert.ok(!ss7Query.safeParse({cic:'-1'}).success)
  assert.ok(!ss7Query.safeParse({state:'other'}).success)
})
test('ISUP timeline keeps observed messages in time order including unanswered calls',()=>{
  const row={time_iam:'00:00:00',time_acm:'00:00:01',time_cpg:null,time_anm:'00:00:02',time_rel:'00:00:12',time_rlc:'00:00:13'}
  assert.equal(isupSequence(row).map(x=>x.message).join(' '),'IAM ACM ANM REL RLC')
  assert.deepEqual(isupSequence({...row,time_cpg:'00:00:00.5',time_anm:null}).map(x=>x.message),['IAM','CPG','ACM','REL','RLC'])
})

test('reference M3UA fixture has five SCTP messages on circuit 42',()=>{
  const packets=[...capture([isupCapture(100)]).packets]
  assert.deepEqual(packets.map(p=>p.time/1000000),[100,101,102,112,113])
  for (const {record} of packets) {
    assert.equal(record[16+14+9],132)
    assert.equal(record.readUInt16LE(16+34+28+24),42)
  }
  assert.deepEqual(packets.map(p=>p.record[16+34+28+26]),[1,6,9,12,16])
})

test('SS7 filters and PCAP permissions reject ambiguous ranges and arbitrary paths',()=>{
  const path='/api/ss7/pcap'
  assert.deepEqual(apiRights(path,'GET',{}),['ss7','pcap'])
  assert.equal(apiRights(path,'GET',{},true),null)
  assert.equal(apiRights(path,'GET',{},false,true),null)
  const date='2026-01-01 10:11:12',stem='1797751914000000-42-1-2-123456789012-987654321000'
  assert.equal(spoolPath(date,stem,'SS7'),'2026-01-01/10/11/SS7/'+stem+'.pcap')
  assert.throws(()=>spoolPath(date,'../../other','SS7'))
  assert.equal(ss7Query.parse({progress_timeMin:'0.3',caller:'123',opc:'0'}).progress_timeMin,0.3)
  for(const q of [{opcMin:'4',opcMax:'4'},{cic:'2',cicMax:'4'},{durationMin:'-2'},{from:'2026-01-01T00:00:00Z'}])
    assert.equal(ss7Query.safeParse(q).success,false)
})
