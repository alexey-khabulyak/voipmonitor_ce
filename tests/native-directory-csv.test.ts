import test from 'node:test'
import assert from 'node:assert/strict'
import type { Kysely } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { nativeCsvText, nativeDirectoryCsv } from '../server/utils/native-directory-csv.ts'
import { directoryCsvQuery, directoryCsvSelection } from '../shared/nativeDirectoryCsv.ts'

test('CSV follows GUI 2026.9.2 column order, separator line, native fields and empty values',()=>{
  const base={id:1,descr:'West',note:'Test, "note"\nLine'}
  assert.equal(nativeCsvText('ip',[{...base,ip:'192.0.2.1\n198.51.100.0/24',server:1,trunk:0,sip_history_group:1}]),
    'sep=;\nid;descr;ip;trunk;server;sip_history_group;note\n\n1;West;"192.0.2.1\n198.51.100.0/24";0;1;1;"Test, ""note""\nLine"')
  assert.equal(nativeCsvText('domain',[{...base,domain:'lab.example',side:null,note:null}]),
    'sep=;\nid;descr;domain;side;note\n\n1;West;lab.example;;')
  assert.equal(nativeCsvText('ua',[{...base,ua:'Phone%,Soft',note:null}]),
    'sep=;\nid;descr;ua;note\n\n1;West;Phone%,Soft;')
  const host={id:1,name:'West',ip:'192.0.2.1',mask:32,port:5060,color:'ABCDEF',sensors_id:'9,41'}
  assert.ok(nativeCsvText('hostname',[{...host,sensors_id:'-2'}]).endsWith(';="-2"'))
  assert.ok(nativeCsvText('hostname',[{...host,sensors_id:'9,-2'}]).endsWith(';9,-2'))
  assert.equal(nativeCsvText('hostname',[host,{id:2,name:'East',ip:'192.0.2.2',mask:0,port:0,color:null,sensors_id:null}]),
    'sep=;\nid;name;ip;mask;port;color;sensors_id\n\n1;West;192.0.2.1;32;5060;ABCDEF;9,41\n2;East;192.0.2.2;0;0;;')
})

test('CSV preserves numeric prefixes and quotes single fields without treating user text as formulas',()=>{
  assert.equal(nativeCsvText('number',[
    {id:1,descr:'East;Lab',number:'+4930%',note:'one 77'},
    {id:2,descr:'North',number:'+15551212',note:'quoted "test"'},
    {id:3,descr:'West',number:'00123',note:'test;test'},
  ]),'sep=;\nid;descr;number;note\n\n1;"East;Lab";+4930%;one 77\n2;North;="+15551212";"quoted ""test"""\n3;West;00123;"test;test"')
  const csv=nativeCsvText('ua',[{id:7,descr:'=1+1',ua:' +SUM(1)',note:'@test'}])
  assert.ok(csv.endsWith("7;'=1+1;' +SUM(1);'@test"))
})

test('native directory exports require the matching directory, a bounded ID selection and no restrictions',async()=>{
  const user:Identity={id:'gui:2',name:'Lab',provider:'voipmonitor',pending:false,grants:[],
    nativeActions:{auditMode:0,fax:false,messageFile:false,uploadPcap:false,journals:'none',codebooks:['ip']}}
  const api='/api/native-directory-csv'
  const db={} as Kysely<Schema>
  assert.deepEqual(apiRights(api,'POST',{kind:'ip'},false,false,user),[])
  assert.deepEqual(apiRights(api,'POST',{kind:'hostname'},false,false,user),['aliases'])
  assert.equal(apiRights(api,'GET',{kind:'ip'},false,false,user),null)
  assert.equal(apiRights(api,'POST',{kind:'number'},false,false,user),null)
  assert.equal(apiRights(api,'POST',{kind:'ip'},true,false,user),null)
  assert.equal(apiRights(api,'POST',{kind:'ip'},false,true,user),null)
  for(const kind of ['hostname','domain'] as const) await assert.rejects(nativeDirectoryCsv(db,user,kind,[1]),{statusCode:403})
  for(const patch of [{pending:true},{restricted:true},{provider:undefined}])
    await assert.rejects(nativeDirectoryCsv(db,{...user,...patch},'ip',[1]),{statusCode:403})
  for(const ids of [[1,1],[],[0],['1'],[1.2],Array.from({length:1001},(_,i)=>i+1)])
    assert.equal(directoryCsvSelection.safeParse({ids}).success,false)
  assert.equal(directoryCsvQuery.safeParse({kind:'users'}).success,false)
  assert.equal(directoryCsvQuery.safeParse({kind:'ip',table:'users'}).success,false)
})
