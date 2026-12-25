import assert from 'node:assert/strict'
import test from 'node:test'
import { cdrCsvColumns, csvEncoder, csvChunks } from '../server/utils/cdr-csv.ts'
import { recordKey, selectedKeys } from '../server/utils/call-key.ts'
import { maxSelectedCalls } from '../shared/cdr.ts'
import { ipRewriter } from '../shared/ipRewrite.ts'

const row = {
  ID: '18446744073709551615', caller: '000123', called: '+7000123', calldate: '2026-12-17 10:46:43',
  callend: null, callerName: 'Имя, "A";\r\nстрока', sipText: '200 OK', duration: 12, connect_duration: 0,
  callId: 'ID/1', sourcePort: 5060, payload: 316, a_mos_min_mult10: 45, b_mos_min_mult10: 0,
  uaA: '  =1+1', uaB: '@SUM(1)', id_sensor: null, whohanged: 'caller',
} as Parameters<ReturnType<typeof csvEncoder>['line']>[0]

test('Simple CDR all and explicit fields cannot restore diagnostic columns',()=>{
  const simple={simpleCdr:true,auditMode:0,fax:false,uploadPcap:false,journals:'none',messageFile:false} as const
  assert.equal(cdrCsvColumns('all'), 'all')
  assert.deepEqual(cdrCsvColumns('all',simple),['ID','calldate','duration','payload','caller','called','lastSIPresponseNum'])
  assert.deepEqual(cdrCsvColumns(['called','ID'],simple),['called','ID'])
  assert.equal(cdrCsvColumns(['ID','source'],simple),null)
  assert.equal(cdrCsvColumns(['lastSIPresponseNum'],{...simple,connectedOnly:true}),null)
  const columns=cdrCsvColumns('all',{...simple,connectedOnly:true})!
  assert.doesNotMatch(csvEncoder(columns,'UTC',false).line(row),/Call-ID|SUM|200 OK|ID\/1/)
})

test('CSV preserves field order, raw numbers, UTF-8, UTC, nulls and zero', () => {
  const csv = csvEncoder(['called','caller','ID','calldate','callend','connect_duration','payload'], 'UTC', false)
  const sensor = csvEncoder(['id_sensor'], 'UTC', false)
  assert.equal(sensor.line(row), '""\r\n')
  assert.equal(sensor.line({...row,id_sensor:1}), '"1"\r\n')
  assert.equal(csv.header, '"Куда","Откуда","ID","Начало (UTC)","Конец (UTC)","Разговор, с","Кодек"\r\n')
  assert.equal(csv.line(row), '"+7000123","000123","18446744073709551615","2026-12-17 10:46:43","","0","Opus"\r\n')
})

test('Excel uses BOM, text IDs, local wall time, decimal comma and quoted headers with line breaks', () => {
  const csv = csvEncoder('all', 'Europe/Moscow', true)
  assert.ok(csv.header.startsWith('\uFEFF"ID";"Начало (Europe/Moscow)"'))
  const line = csv.line(row)
  for (const fragment of ['"\t18446744073709551615"', '"\t000123"', '"\t+7000123"', '"2026-12-17 13:46:43"',
    '"Имя, ""A"";\r\nстрока"', '"ID/1"', '"5060"', '"4,5";""', '"Откуда (A)"']) assert.ok(line.includes(fragment),fragment)
  assert.ok(!/dtmf|нажати/i.test(csv.header))
  // 0 and 255 mean that the sensor has no estimate, not a score.
  const pair = csvEncoder(['mos'], 'UTC', false)
  assert.equal(pair.line({ ...row, a_mos_min_mult10: 255 }), '"— / —"\r\n')
  assert.equal(pair.line({ ...row, a_mos_min_mult10: 1, b_mos_min_mult10: 44 }), '"0.1 / 4.4"\r\n')
})

test('CSV neutralizes spreadsheet expressions in untrusted fields and still quotes delimiters', () => {
  for (const excel of [true,false]) {
    const encoder = csvEncoder(['caller'], 'UTC', excel)
    for (const caller of ['=1+1', '+1+1', '-1+1', '\t @SUM(1)', '\n\r=1', '\uFEFF＝1', '\0+1*2'])
      assert.ok(encoder.line({...row,caller}).startsWith('"\''))
    assert.equal(encoder.line({...row,caller:'x";=2'}), '"x"";=2"\r\n')
  }
})

test('CSV IP privacy applies to both sides, strips free text and preserves number masks and raw exports',()=>{
  const ip='192.0.2.5'
  const record={...row,source:ip,destination:'198.51.100.5',caller:'****34',called:'sip:user@'+ip,
    callerName:ip,callerDomain:ip,calledDomain:ip,callId:'ABC@'+ip,uaA:ip,uaB:ip,sipText:'200 '+ip}
  const rewrite=ipRewriter([{source:ip,sourcePrefix:32,target:'203.0.113.1',targetPrefix:32,note:''}])
  for (const excel of [true,false]) {
    const text=csvEncoder('all','UTC',excel,'en',rewrite).line(record)
    assert.ok(!text.includes(ip) && !text.includes(record.destination))
    assert.ok(text.includes('203.0.113.1') && text.includes('****34'))
    assert.ok(csvEncoder('all','UTC',excel).line(record).includes(ip))
  }
  const hide=csvEncoder(['destination','source','caller','called'],'UTC',false,'ru',ipRewriter([]))
  assert.equal(hide.line({...record,called:'+7000'}),'"","","****34","+7000"\r\n')
})

test('call direction labels are localized in visible and full exports',()=>{
  const inbound={...row,direction:'inbound' as const}
  assert.equal(csvEncoder(['direction'],'UTC',false,'en').line(inbound),'"Inbound"\r\n')
  assert.ok(csvEncoder('all','UTC',true,'ru').line(inbound).includes('"Входящий"'))
  assert.equal(csvEncoder(['direction'],'UTC',false).line({...row,direction:null}),'""\r\n')
})

test('selected calls require both key parts and reject excess or invalid data', () => {
  const key = { ID:row.ID, calldate:row.calldate }
  assert.ok(recordKey.safeParse(key).success)
  for (const fraction of ['.0','.123','.123456']) {
    const call = {...key,calldate:key.calldate+fraction}
    assert.deepEqual(selectedKeys.parse([call]), [call])
  }
  for (const fraction of ['.','.1234567','.123Z','.123\n','.1e2'])
    assert.equal(recordKey.safeParse({...key,calldate:key.calldate+fraction}).success,false)
  for (const invalid of [{...key, ID:'18446744073709551616'}, {ID:'1'}, {...key,calldate:'2026-02-31 00:00:00'}, {...key, caller:'x'}])
    assert.equal(recordKey.safeParse(invalid).success, false)
  assert.ok(selectedKeys.safeParse(Array(maxSelectedCalls).fill(key)).success)
  assert.equal(selectedKeys.safeParse(Array(maxSelectedCalls + 1).fill(key)).success, false)
  assert.equal(selectedKeys.safeParse([]).success, false)
})

test('stream starts before reading all rows, writes one header and releases source after early close', async () => {
  let read = 0, closed = false
  async function* source() {
    try { for(let i=0; i<50000; i++) { read++; yield row } }
    finally { closed = true }
  }
  const encoder = csvEncoder(['caller','ID'], 'UTC', true)
  const stream = csvChunks(source(), encoder)
  const first = await stream.next()
  assert.ok(!first.done && first.value.startsWith(encoder.header))
  assert.ok(read > 0 && read < 50000)
  await stream.return(undefined)
  assert.ok(closed)
  let count = 0, headers = 0
  for await (const chunk of csvChunks(source(),encoder)) {
    if (chunk.startsWith(encoder.header)) headers++
    count += chunk.split('\r\n').length - 1
    assert.ok(chunk.length < 33000)
  }
  assert.equal(count,50001)
  assert.equal(headers,1)
  const empty = await csvChunks([],encoder).next()
  assert.equal(empty.value,encoder.header)
})
