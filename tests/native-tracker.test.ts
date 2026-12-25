import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { issueNativeShare,openNativeShare } from '../server/utils/native-share.ts'
import { nativeTicketChange,ticketSearch } from '../shared/nativeTickets.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { Identity } from '../shared/access.ts'

const key={ID:'18446744073709551615',calldate:'2026-12-19 10:11:12.000'}
const fields={title:'Case',description:'Note',status:13,category:57,priority:5,assigned:9,deadline:'2026-12-29 05:30:00'}
const version='a'.repeat(64)

test('Tracker keeps stock IDs, validates dates and requires both components of the call key',()=>{
  const create=(f:object)=>nativeTicketChange.safeParse({action:'create',fields:f,call:key}).success
  assert.ok(create(fields))
  assert.ok(nativeTicketChange.safeParse({action:'edit',id:1,version,fields:{...fields,title:'MOS < 4',description:'1<2, 4 > 3, <=5'}}).success)
  for(const body of ['<iframe>','</textarea>','<!--','<?xml','<Img src=x>'])
    assert.equal(nativeTicketChange.safeParse({action:'comment',id:1,version,body}).success,false)
  for(const delta of [{status:0},{title:' '},{assigned:-1},{priority:128},{category:0},{deadline:'2026-02-29 05:30:00'},{created_uid:1}])
    assert.equal(create({...fields,...delta}),false)
  assert.equal(ticketSearch.safeParse({cdr:key.ID}).success,false)
  assert.equal(ticketSearch.safeParse({date:key.calldate}).success,false)
  assert.equal(ticketSearch.parse({status:'13',cdr:key.ID,date:key.calldate}).status,13)
  assert.equal(ticketSearch.safeParse({cdr:'18446744073709551616',date:key.calldate}).success,false)
})

test('Tracker requires a version and refuses forged author, executable markup and attachment fields',()=>{
  for(const cmd of [{action:'edit',fields},{action:'comment',body:'Checked'},{action:'link',call:key}]) {
    assert.ok(nativeTicketChange.safeParse({...cmd,id:2,version}).success)
    assert.equal(nativeTicketChange.safeParse({...cmd,id:2}).success,false)
    assert.equal(nativeTicketChange.safeParse({...cmd,id:2,version,created_uid:3}).success,false)
  }
  for(const extra of [{body:'<script>'},{body:'  '},{attachment_content:'payload'}])
    assert.equal(nativeTicketChange.safeParse({action:'comment',id:2,version,body:'test',...extra}).success,false)
})

test('Tracker endpoints require native rights and cannot fall back to local tickets',()=>{
  const user:Identity={id:'gui:7',grants:['tickets','calls','details'],name:'example',pending:false,provider:'voipmonitor'}
  const route=(path:string,actor=user)=>apiRights(path,'GET',{},false,false,actor)
  assert.deepEqual(route('/api/native-tickets'),user.grants)
  assert.equal(route('/api/native-tickets',{...user,restricted:true}),null)
  assert.equal(route('/api/native-tickets',{...user,provider:undefined}),null)
  for(const path of ['/api/tickets','/api/tickets/1','/api/tickets/assignees']) assert.equal(route(path),null)
})

test('a protected CDR link requires its password and server key, preserves precision and expires at the boundary',()=>{
  const old=process.env.VOIPUI_SHARE_KEY
  try {
    process.env.VOIPUI_SHARE_KEY=randomBytes(32).toString('hex')
    const options={validDays:1,anonIps:true,rtp:false}
    const {token,password,expires}=issueNativeShare(5,key,options,100)
    assert.deepEqual(openNativeShare(token,password,expires-1),
      {uid:5,id:key.ID,date:key.calldate,expires,anonIps:true,rtp:false})
    assert.equal(openNativeShare(token,password,expires),undefined)
    assert.equal(openNativeShare(token,'A'.repeat(24),101),undefined)
    assert.equal(openNativeShare(token,issueNativeShare(5,key,options,100).password,101),undefined)
    process.env.VOIPUI_SHARE_KEY=randomBytes(32).toString('hex')
    assert.equal(openNativeShare(token,password,101),undefined)
    process.env.VOIPUI_SHARE_KEY='invalid'
    assert.throws(()=>issueNativeShare(5,key,options))
  } finally {
    if(old===undefined) delete process.env.VOIPUI_SHARE_KEY
    else process.env.VOIPUI_SHARE_KEY=old
  }
})
