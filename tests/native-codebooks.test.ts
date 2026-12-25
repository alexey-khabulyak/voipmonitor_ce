import { applyGroupRules,matches } from '../server/utils/rule-sql.ts'
import { sql } from 'kysely'
import { parseRules } from '../shared/cdrRules.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Kysely } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { Identity } from '../shared/access.ts'
import { codebookChange, codebookEntries, codebookFits, codebookQuery } from '../shared/nativeCodebooks.ts'
import { codebookAccess, codebookRow, nativeCodebooks } from '../server/utils/native-codebooks.ts'

const raw={name:'Phones',members:'500,77%',note:'Test\nLine'}
const data={...raw,kind:'number' as const}
const change={revision:'0'.repeat(64),data}

test('the editor keeps original group text and validates every entry with the CDR parser',()=>{
  assert.deepEqual(codebookChange.parse(change).data,data)
  assert.deepEqual(codebookEntries('number',data.members),['500%','77%'])
  for(const patch of [{id:0},{id:'3'},{revision:'bad'},{extra:1},{data:null}])
    assert.equal(codebookChange.safeParse({...change,...patch}).success,false)
  for(const patch of [{kind:'period'},{side:1},{server:true},{name:'<b>X'},{note:'\u0000'},
    {members:'500,,1'},{members:'500,R((a+)+)'},{members:'1'.repeat(1025)}])
    assert.equal(codebookChange.safeParse({...change,data:{...data,...patch}}).success,false)
  const members=Array.from({length:101},(_,i)=>String(i)).join(',')
  const entries=codebookEntries('number',members)!
  assert.equal(entries.length,101)
  assert.equal(parseRules(members),null)
  const seen:string[]=[]
  applyGroupRules(entries,r=>{seen.push(r.value);return matches(sql`caller`,r)})
  assert.equal(seen.at(-1),'100%')
  assert.equal(codebookEntries('number',members+',!'),null)
  assert.equal(codebookQuery.safeParse({kind:'ip',table:'users'}).success,false)
  assert.equal(codebookQuery.safeParse({kind:'unknown'}).success,false)
  assert.equal(codebookFits({...data,note:'Тест'},['members','name']),true)
  assert.equal(codebookFits({...data,note:'Тест'},['note']),false)
})

test('invalid or truncated groups stay read-only and flags are specific to their table',()=>{
  const ip={...raw,id:5,members:'192.0.2.0/24',server:1,trunk:0,sipHistory:1}
  const parsed=codebookRow('ip',ip)
  assert.ok(parsed.supported && parsed.server && parsed.sipHistory && !parsed.trunk)
  assert.equal(codebookRow('ip',{...ip,sipHistory:2}).supported,false)
  assert.equal(codebookRow('ip',{...ip,members:'192.0.2.1/24'}).supported,false)
  assert.equal(codebookRow('ua',{...raw,id:3,members:'R(^Phone$)',note:'A'.repeat(2049)}).supported,false)
  const domain={...raw,id:1,members:'lab.example'}
  for(const side of [0,null,1,2])assert.equal(codebookRow('domain',{...domain,side}).supported,true)
  assert.equal(codebookRow('domain',{...domain,side:3}).supported,false)
  assert.equal(codebookRow('number',{...raw,id:4,name:'A'.repeat(256)}).supported,false)
})

test('editing requires all column permissions on the selected transactional table',()=>{
  const columns=['id','descr','note','ip','server','trunk','sip_history_group']
    .map(col=>({col,engine:'InnoDB',encoding:'latin1',actions:col==='id'?'select':'select,insert,update'}))
  const none={create:false,edit:false}
  assert.deepEqual(codebookAccess('ip',columns,true).rights,{create:true,edit:true})
  assert.deepEqual(codebookAccess('ip',columns,false).rights,none)
  assert.deepEqual(codebookAccess('ip',columns.map(c=>c.col==='note'?{...c,actions:'select,update'}:c),true).rights,{create:false,edit:true})
  assert.deepEqual(codebookAccess('ip',columns.map(c=>({...c,engine:'MyISAM'})),true).rights,none)
  assert.throws(()=>codebookAccess('ip',columns.slice(0,-1),true),{statusCode:403})
})

test('native writes reject hidden groups, local identities and cross-kind requests before opening MySQL',async()=>{
  const db={} as Kysely<Schema>
  const user:Identity={id:'gui:1',name:'Lab',grants:[],pending:false,provider:'voipmonitor',
    nativeActions:{auditMode:0,fax:false,messageFile:false,uploadPcap:false,journals:'none',codebooks:['ip','number'],codebookEdit:true}}
  await assert.rejects(nativeCodebooks(db,user,'ip',change),{statusCode:400})
  await assert.rejects(nativeCodebooks(db,user,'domain'),{statusCode:403})
  for (const patch of [{provider:undefined},{restricted:true},{pending:true},{nativeActions:undefined},{numberMask:'hidden' as const}])
    await assert.rejects(nativeCodebooks(db,{...user,...patch},'number',change),{statusCode:403})
})
