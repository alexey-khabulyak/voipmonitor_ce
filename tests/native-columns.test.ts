import test from 'node:test'
import assert from 'node:assert/strict'
import { cdrColumnsFor, columnSettings, defaultColumns, restoreColumns } from '../app/utils/cdrColumns.ts'
import { liveColumns } from '../app/utils/liveList.ts'
import { nativeGrid, personalGridRow } from '../server/utils/native-columns.ts'

test('connected-only CDR omits lastresponse without changing the saved GUI column',()=>{
  const user={id:'gui:1',name:'test',pending:false,grants:[],
    nativeActions:{connectedOnly:true,auditMode:0,fax:false,uploadPcap:false,journals:'none',messageFile:false} as const}
  const defaults=cdrColumnsFor(user)
  const config={lastresponse:{width:163,hidden:false}}
  const grid=nativeGrid('cdrColumns',JSON.stringify(config),defaults)!
  assert.doesNotMatch(grid.value,/lastSIPresponseNum/)
  const simple={...user,nativeActions:{...user.nativeActions,simpleCdr:true as const}}
  assert.deepEqual(cdrColumnsFor(simple).map(c=>c.key),['ID','calldate','duration','caller','called'])
  assert.equal(cdrColumnsFor({...simple,nativeActions:{...simple.nativeActions,connectedOnly:undefined}}).length,6)
  assert.deepEqual(JSON.parse(grid.merge(columnSettings(defaultColumns()))),config)
  assert.ok(cdrColumnsFor({...user,nativeActions:undefined}).some(c=>c.key==='lastSIPresponseNum'))
})

test('CDR reordering leaves a hidden GUI-only slot between two known neighbours',()=>{
  const defaults=defaultColumns()
  const config={caller2:{position_before:'vendor'},vendor:{position_after:'caller2',position_before:'called2',hidden:true,width:234},
    called2:{position_after:'vendor'}}
  const grid=nativeGrid('cdrColumns',JSON.stringify(config),defaults)!
  assert.doesNotMatch(grid.value,/vendor/)
  const cols=restoreColumns(grid.value,defaults)
  const a=cols.findIndex(c=>c.key==='caller'),b=cols.findIndex(c=>c.key==='called')
  ;[cols[a],cols[b]]=[cols[b]!,cols[a]!]
  const raw=grid.merge(columnSettings(cols)),saved=JSON.parse(raw)
  assert.deepEqual(saved.vendor,{...config.vendor,position_after:'called2',position_before:'caller2'})
  assert.equal(saved.called2.position_before,'vendor')
  assert.equal(saved.caller2.position_after,'vendor')
  assert.equal(nativeGrid('cdrColumns',raw,defaults)?.value,columnSettings(cols))
})

test('only unambiguous private rows may be imported or edited, even with MySQL bigNumberStrings',()=>{
  const row={personal:'1',config:'{}'}
  assert.ok(personalGridRow([]))
  assert.ok(personalGridRow([row]))
  assert.ok(personalGridRow([{...row,personal:1}]))
  assert.equal(personalGridRow([row,row]),false)
  for(const personal of [0,'0',null,2]) assert.equal(personalGridRow([{...row,personal}]),false)
  assert.equal(personalGridRow([{...row,config:null}]),false)
})

test('CDR imports only matching fields and leaves other GUI settings private and intact',()=>{
  const config={
    caller2:{width:181,hidden:true,format:'preserve'},called2:{width:110},
    'caller2/srcSimple':{width:135}, _sorter_:{name:'custom_field'}, custom:{hidden:false},
  }
  const defaults=defaultColumns()
  const layout=nativeGrid('cdrColumns',JSON.stringify(config),defaults)!
  assert.doesNotMatch(layout.value,/custom|format|preserve|srcSimple/)
  const cols=restoreColumns(layout.value,defaults)
  const caller=cols.find(c=>c.key==='caller')!
  assert.equal(caller.width,181)
  assert.equal(caller.visible,false)
  caller.visible=true
  cols.find(c=>c.key==='progress_time')!.visible=true
  const saved=JSON.parse(layout.merge(columnSettings(cols)))
  assert.deepEqual(saved,{...config,caller2:{...config.caller2,hidden:false}})
})

test('Live grid uses dataIndex/headerLang and round trips neighbour changes',()=>{
  const defaults=liveColumns()
  const config={'callerip/callerip':{width:205},callerip:{hidden:true},called:{position_before:'caller'},
    caller:{position_after:'called'},'sipproxies/sipproxies':{hidden:false}}
  const layout=nativeGrid('liveColumns',JSON.stringify(config),defaults)!
  const cols=restoreColumns(layout.value,defaults)
  assert.equal(cols[1]!.key,'called')
  assert.equal(cols.find(c=>c.key==='source')!.width,205)
  assert.equal(cols.find(c=>c.key==='proxy')!.visible,true)
  cols.unshift(cols.splice(4,1)[0]!)
  const request=columnSettings(cols)
  const raw=layout.merge(request)
  assert.equal(JSON.parse(raw).duration.position_before,'calldate/time')
  assert.equal(nativeGrid('liveColumns',raw,defaults)?.value,request)
})

test('do not overwrite invalid GUI documents or import out-of-range widths',()=>{
  const defaults=defaultColumns()
  for(const raw of ['bad','[]','null','{"caller2":[]}','{"caller2":{"position_before":"caller2"}}',' '.repeat(65537)]) {
    assert.equal(nativeGrid('cdrColumns',raw,defaults),null)
  }
  const layout=nativeGrid('cdrColumns','{"caller2":{"width":42}}',defaults)!
  assert.equal(layout.value,columnSettings(defaults))
  assert.equal(layout.merge(layout.value),'{"caller2":{"width":42}}')
})
