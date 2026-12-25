import test from 'node:test'
import assert from 'node:assert/strict'
import { clearJournalTotals,journalTotals,keepJournalTotals } from '../server/utils/journal-totals.ts'

const start=1_800_000_000_000
const totals={total:81,answered:75,average:43,expiry:null}
const make=(sensor=41,sql='select count(*) from cdr where id_sensor=? and calldate>=?')=>
  (at:number)=>({compile:()=>({sql,parameters:[sensor,at-3600000]})})

test('pagination reuses only the same resolved CDR aggregate and its original time window',()=>{
  const first=journalTotals(undefined,'user','rev',start,make())
  assert.equal(first.totals,undefined)
  keepJournalTotals(first.key,start,totals)
  const now=start+12_000
  const next=journalTotals(first.key,'user','rev',now,make())
  assert.deepEqual(next.totals,totals)
  assert.equal(next.at,start)
  assert.equal(next.key,first.key)
  for(const other of [
    journalTotals(undefined,'user','rev',now,make()),
    journalTotals('bad','user','rev',now,make()),
    journalTotals(first.key,'other','rev',now,make()),
    journalTotals(first.key,'user','new',now,make()),
    journalTotals(first.key,'user','rev',now,make(42)),
    journalTotals(first.key,'user','rev',now,make(41,'different filter')),
  ]) {
    assert.equal(other.totals,undefined)
    assert.equal(other.at,now)
  }
  assert.equal(journalTotals(first.key,'user','rev',start+30000,make()).totals,undefined)
  clearJournalTotals()
  assert.equal(journalTotals(first.key,'user','rev',now,make()).totals,undefined)
})

test('a CDR aging out ends reuse early and pagination cannot extend it',()=>{
  const {key}=journalTotals(undefined,'user','rev',start,make())
  keepJournalTotals(key,start,{...totals,expiry:start/1000+5})
  const read=(ms:number)=>journalTotals(key,'user','rev',start+ms,make()).totals
  assert.equal(read(4999)?.total,81)
  assert.equal(read(5000),undefined)
  assert.equal(read(-1),undefined)
})

test('journal totals retain at most 256 recent aggregates',()=>{
  clearJournalTotals()
  for(let i=0;i<257;i++) keepJournalTotals(journalTotals(undefined,'user','rev',start,make(i)).key,start,totals)
  const read=(i:number)=>journalTotals(journalTotals(undefined,'user','rev',start,make(i)).key,'user','rev',start+5,make(i))
  assert.equal(read(0).totals,undefined)
  assert.equal(read(1).totals?.total,81)
  clearJournalTotals()
})
