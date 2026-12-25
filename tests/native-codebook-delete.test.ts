import test from 'node:test'
import assert from 'node:assert/strict'
import type { Kysely } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { Identity } from '../shared/access.ts'
import { codebookDelete } from '../shared/nativeCodebooks.ts'
import { codebookReferenced, knownCodebookKey } from '../server/utils/native-codebook-references.ts'
import { nativeCodebooks } from '../server/utils/native-codebooks.ts'

const deletion={action:'delete' as const,id:5,revision:'a'.repeat(64)}
test('foreign key metadata accepts MySQL integer strings only for the current schema and known relationships',()=>{
  const key={localSchema:'1',source:'alerts_groups_last',field:'ip_group_id',target:'id'}
  assert.equal(knownCodebookKey('ip',key),true)
  assert.equal(knownCodebookKey('ip',{...key,localSchema:1}),true)
  assert.equal(knownCodebookKey('domain',key),false)
  for(const patch of [{localSchema:'0'},{localSchema:0},{source:'unknown'},{field:'other'},{target:'name'}])
    assert.equal(knownCodebookKey('ip',{...key,...patch}),false)
})

test('native group deletion requires one positive ID and a revision, with no force or cross-table option',async()=>{
  assert.deepEqual(codebookDelete.parse(deletion),deletion)
  for(const patch of [{id:0},{id:5.5},{id:'5'},{id:[5]},{revision:'bad'},{action:'drop'},{force:true},{table:'users'},{csv:''}])
    assert.equal(codebookDelete.safeParse({...deletion,...patch}).success,false)
  const db={} as Kysely<Schema>
  const reader:Identity={id:'gui:1',name:'Lab',grants:[],pending:false,provider:'voipmonitor',
    nativeActions:{auditMode:0,fax:false,messageFile:false,uploadPcap:false,journals:'none',codebooks:['ip']}}
  const editor={...reader,nativeActions:{...reader.nativeActions!,codebookEdit:true as const}}
  for (const actor of [reader,{...editor,restricted:true},{...editor,pending:true},{...editor,numberMask:'hidden' as const}])
    await assert.rejects(nativeCodebooks(db,actor,'ip',deletion),{statusCode:403})
  await assert.rejects(nativeCodebooks(db,editor,'number',deletion),{statusCode:403})
})

test('GUI soft references use group IDs, including lists, both parties, embedded filters and numeric strings',()=>{
  const text=JSON.stringify({
    sipcallerip_group_id:'1,12',caller_group_id:[2,12],caller_domain_group_id:3,a_ua_group_id:'4',
    nested:[{filters:JSON.stringify({called_group_id:'005',sipcalledip_group_id:[11]})}],
  })
  for (const [i,kind] of (['ip','number','domain','ua'] as const).entries()) {
    assert.equal(codebookReferenced(text,kind,i+1),true)
    assert.equal(codebookReferenced(text,kind,(i+1)%4+1),false)
    assert.equal(codebookReferenced(null,kind,1),false)
    assert.equal(codebookReferenced('',kind,1),false)
    assert.equal(codebookReferenced('{"new_group_id":5}',kind,5),true)
  }
  assert.equal(codebookReferenced(text,'number',5),true)
  assert.equal(codebookReferenced(text,'ip',11),true)
  assert.equal(codebookReferenced(text,'ip',12),true)
  assert.equal(codebookReferenced('{"ip_group_id":"15,55,50"}','ip',5),false)
  assert.equal(codebookReferenced('{"columns":["caller_group_id"],"width":5}','number',5),false)
})

test('unknown or excessive saved configuration cannot be treated as an empty reference list',()=>{
  assert.throws(()=>codebookReferenced('not-json','number',5))
  assert.throws(()=>codebookReferenced('{"filter":"{bad"}','domain',5))
  assert.throws(()=>codebookReferenced('['.repeat(28)+'1'+']'.repeat(28),'ip',5),{statusCode:413})
})
