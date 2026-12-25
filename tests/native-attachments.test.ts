import test from 'node:test'
import assert from 'node:assert/strict'
import type { H3Event } from 'h3'
import type { Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { attachmentId,attachmentName,attachmentResponse,attachmentBytes } from '../server/utils/native-attachment.ts'
import { attachmentInput,attachmentLimit } from '../shared/nativeAttachment.ts'
import { noteChange } from '../server/utils/cdr-notes.ts'
import { nativeTicketChange } from '../shared/nativeTickets.ts'

test('only new notes and comments accept a bounded file without client-controlled metadata',()=>{
  const file={name:'тест.txt',data:'AAH/'}
  const revision='a'.repeat(64)
  assert.ok(noteChange.safeParse({action:'create',body:'ok',file}).success)
  assert.ok(nativeTicketChange.safeParse({action:'comment',id:1,body:'ok',version:revision,file}).success)
  assert.ok(!noteChange.safeParse({action:'edit',id:'1',revision,body:'ok',file}).success)
  for(const name of ['','../x','..','a\\b','<b>','a\r\nb','x\u202ey','a'.repeat(256)])
    assert.ok(!attachmentInput.safeParse({...file,name}).success)
  for(const extra of [{data:''},{data:' !!?'},{size:42},{type:'text/html'}])
    assert.ok(!attachmentInput.safeParse({...file,...extra}).success)
  assert.deepEqual(attachmentBytes(file),Buffer.from([0,1,255]))
  assert.equal(attachmentBytes({...file,data:Buffer.alloc(attachmentLimit).toString('base64')}).length,attachmentLimit)
  for(const data of ['AAB=',Buffer.alloc(attachmentLimit+1).toString('base64')])
    assert.throws(()=>attachmentBytes({...file,data}),{statusCode:400})
})

test('only authenticated GUI routes can return attachments with parent permissions',()=>{
  const user:Identity={id:'gui:4',name:'test',provider:'voipmonitor',pending:false,grants:['tickets','calls','details']}
  const note='/api/calls/10/note-attachment',ticket='/api/native-ticket-attachment'
  assert.deepEqual(apiRights(note,'GET',{},true,false,user),['calls','details'])
  assert.deepEqual(apiRights(ticket,'GET',{},false,false,user),user.grants)
  assert.equal(apiRights(ticket,'GET',{},true,false,user),null)
  for(const path of [note,ticket]) {
    assert.equal(apiRights(path,'GET',{},false,false,{...user,provider:undefined}),null)
    assert.equal(apiRights(path,'GET',{},false,true,user),null)
    assert.equal(apiRights(path,'POST',{},false,false,user),null)
  }
})

test('attachment ids must be canonical positive INT keys',()=>{
  for(const id of ['','01','+1','0','2147483648',1,['1'],'1.0','1e2']) assert.equal(attachmentId.safeParse(id).success,false)
  assert.equal(attachmentId.parse('2147483647'),2147483647)
})

test('downloads are binary, never inline and cannot set a header or path via a stored name',()=>{
  const headers:Record<string,string>={}
  const event={node:{res:{setHeader:(key:string,value:string)=>{headers[key]=value}}}} as unknown as H3Event
  const file={name:"../folder\\тест(1).txt\r\nX-Evil: x",size:3,content:Buffer.from([0,128,255])}
  assert.equal(attachmentResponse(event,file),file.content)
  assert.equal(headers['content-type'],'application/octet-stream')
  assert.match(headers['content-disposition']!,/^attachment; .*filename\*=UTF-8''%D1%82/)
  assert.doesNotMatch(headers['content-disposition']!,/folder|[\r\n\\/]|%0[ad]/i)
  assert.equal(attachmentName('..'),'attachment.bin')
  for(const row of [undefined,{...file,name:null},{...file,content:null},{...file,size:1}])
    assert.throws(()=>attachmentResponse(event,row),{statusCode:404})
})
