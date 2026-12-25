import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyLiveFilters, liveColumns, liveFilterKeys, liveMatcher } from '../app/utils/liveList.ts'
import { restoreColumns, journalLayout, columnSettings } from '../app/utils/cdrColumns.ts'
import { callUpdate, collectCalls } from '../server/utils/live-calls.ts'

const header = ['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum',
  'callid','callerip','calledip','sipproxies','custom_header__Call-ID']
const callId = 'aB7%_123@lab.example'
function read(proxy:string | null) {
  return collectCalls([{id:3,name:'West'}],async()=>JSON.stringify([header,
    ['ref1',1797535075,'001','002',14,5,200,callId,'192.0.2.1','192.0.2.2',proxy,'hidden'],
    ['ref2',1797535075,'002','003',14,5,200,callId,'192.0.2.2','192.0.2.3',null,'hidden']]))
}
test('same Call-ID retains independent legs, including proxy-only updates',async()=>{
  const initial = await read(null)
  const after = await read('192.0.2.10, 192.0.2.11,192.0.2.10,invalid')
  const rows = [...after.calls.values()]
  assert.equal(rows.length,2)
  assert.deepEqual(rows[0]!.proxies,['192.0.2.10','192.0.2.11'])
  assert.deepEqual(callUpdate(after,initial)?.rows,[rows[0]])
  assert.equal(JSON.stringify(rows).includes('hidden'),false)
  const matches = (conditions:Partial<ReturnType<typeof emptyLiveFilters>>) =>
    rows.filter(liveMatcher({...emptyLiveFilters(),...conditions})).map(row=>row.caller)
  for(const search of ['ab7%_', 'West', '192.0.2.2', '002']) assert.deepEqual(matches({search}),['001','002'])
  assert.deepEqual(matches({search:'192.0.2.11'}),['001'])
  assert.deepEqual(matches({caller:'001',called:'003'}),[])
  assert.deepEqual(matches({source:'192.0.2.1',destination:'192.0.2.3'}),[])
  assert.deepEqual(matches({proxy:'192.0.2.1'}),[])
  assert.deepEqual(matches({proxy:'192.0.2.11',sensor:'3',callId:'aB7%',called:'02',source:'192.0.2.1'}),['001'])
  assert.deepEqual(matches({callId:'ab7'}),[])
  assert.deepEqual(matches({sensor:'1'}),[])
})
test('masked live lists only offer IP filters and ignore a stored Call-ID column',()=>{
  assert.deepEqual(liveFilterKeys(true),['source','destination','proxy'])
  assert.ok(liveFilterKeys(false).includes('caller'))
  const saved=columnSettings(liveColumns().map(c=>({...c,visible:c.key==='callId'})))
  const restored=restoreColumns(saved,liveColumns(true))
  assert.ok(!restored.some(c=>c.key==='callId'))
  assert.ok(restored.some(c=>c.key==='caller' && c.visible))
})

test('live column settings preserve order, widths and only known fields',()=>{
  const cols=liveColumns().reverse()
  for (const col of cols) col.visible=col.key==='callId'
  cols[0]!.width=425
  const saved=columnSettings(cols)
  assert.deepEqual(restoreColumns(saved,liveColumns()),cols)
  const layout=journalLayout(cols.filter(c=>c.visible),liveColumns())
  assert.equal(layout.minimum,425)
  assert.ok(layout.flexible.has('callId'))
  for (const invalid of ['bad',saved.replace('425','601'),saved.replace('callId','unknown'),saved.replace('true','false')])
    assert.deepEqual(restoreColumns(invalid,liveColumns()),liveColumns())
})
