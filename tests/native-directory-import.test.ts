import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeCsvText } from '../server/utils/native-directory-csv.ts'
import { codebookRows, directoryImport, directoryRows, csvFileLimit } from '../shared/nativeDirectoryImport.ts'

test('native imports parse GUI semicolon files, signed numbers, leading zeroes, quotes and multiline cells',()=>{
  const text=nativeCsvText('ip',[{id:2,descr:'West;Lab',ip:'192.0.2.1\n198.51.100.0/24',server:1,trunk:0,sip_history_group:1,note:'Test, "note"\nLine'}])
  assert.deepEqual(codebookRows('ip',text),[{id:2,data:{kind:'ip',name:'West;Lab',members:'192.0.2.1\n198.51.100.0/24',
    note:'Test, "note"\nLine',server:true,trunk:false,sipHistory:true}}])
  const numbers=nativeCsvText('number',[{id:3,descr:'A',number:'+1408'},{id:4,descr:'B',number:'0044'}])
  assert.deepEqual(codebookRows('number','\ufeff'+numbers.replaceAll('\n','\r\n')+'\r\n').map(row=>row.data.members),['+1408','0044'])
  assert.deepEqual(codebookRows('domain',nativeCsvText('domain',[{id:1,descr:'C',domain:'sip.example',side:2}]))[0]?.data,
    {kind:'domain',name:'C',members:'sip.example',side:2,note:''})
})

test('CSV edits existing IDs and inserts only with an empty ID',()=>{
  const header='sep=;\nid;descr;ua;note\n\n'
  const csv=header+'7;North;Phone%;\n;South;Soft%;\n;West;Handset;'
  assert.deepEqual(codebookRows('ua',csv).map(change=>change.id),[7,undefined,undefined])
  for (const id of [' 7','07','2147483648','1.2']) assert.throws(()=>codebookRows('ua',header+id+';West;Phone%;'))
  assert.throws(()=>codebookRows('ua',header+Array.from({length:501},(_,n)=>';A'+n+';Phone%;').join('\n')))
})

test('malformed, ambiguous or oversized uploads are rejected as a whole',()=>{
  const header='sep=;\nid;descr;ua;note\n\n'
  const good=header+'1;Lab;Phone%;'
  assert.throws(()=>directoryRows('number',good))
  assert.throws(()=>directoryRows('ua',header+'а'.repeat(csvFileLimit/2)))
  assert.equal(directoryImport.safeParse({revision:'a'.repeat(64),csv:good,id:2}).success,false)
  for(const line of ['','1;A;B','1;A;B;C;','1;A;"B;','1;A;"B"x;','1;A;B";','1;A;B;=1+1',
    '1;A;B;="test"',"1;A;B;'@text",'1;A;B;\n1;C;D;','1;A;B;\n2;a;D;','0;A;B;','-1;A;B;','3;A;!X;'])
    assert.throws(()=>codebookRows('ua',header+line),line)
  assert.throws(()=>codebookRows('domain',nativeCsvText('domain',[{id:1,descr:'C',domain:'sip.example',side:3}])))
  assert.throws(()=>codebookRows('ip',nativeCsvText('ip',[{id:1,descr:'C',ip:'192.0.2.1',trunk:2}])))
})
