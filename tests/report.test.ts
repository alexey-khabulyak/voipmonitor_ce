import assert from 'node:assert/strict'
import test from 'node:test'
import { reportHtml, type ReportData } from '../app/lib/callReport.ts'
import { collectReport, reportPreview, reportZip } from '../app/lib/reportFiles.ts'
import type { CallRecord } from '../app/utils/cdr.ts'
import type { SipMessage } from '../shared/sipFlow.ts'

const key = { ID:'7', calldate:'2026-12-17 10:46:43' }
const leg = {
  ...key, caller:'123<svg onload="bad()">', called:'011', callerName:'privateName', callId:'privateId',
  source:'192.0.2.1', destination:'192.0.2.2', sourcePort:5060, destinationPort:5070, lastSIPresponseNum:200,
  duration:12, connect_duration:0, progress_time:0, payload:8, a_mos_min_mult10:42, b_mos_min_mult10:null,
  sipText:'privateReason', notes:'privateNotes', dtmf:'privateKeys'
} as unknown as CallRecord
const empty = (): ReportData => ({ files:[], warnings:[] })
const signal = new AbortController().signal

test('offline report escapes values, selects fields, respects zone and exports only structured SIP/SDP', () => {
  const comment = '</p><script>doBad()</script><img src=x onerror=alert()>'
  const sip = { time:Date.parse('2026-12-17T10:46:43Z')*1000, from:'192.0.2.1', to:'192.0.2.2',
    transport:'UDP', code:null, method:'INVITE', headers:'Authorization: privateSecret', label:'privateLabel',
    sdp:true, body:'v=0\nm=audio 8000 RTP/AVP 8\na=crypto:privateKey\na=ice-pwd:privatePassword' } as SipMessage
  const data = empty()
  data.sip = { limited:false, partial:false, skipped:0, messages:[sip, { ...sip, method:'INFO', body:'Signal=privateDigit' }] }
  const doc = reportHtml(leg, ['basic','sip'], comment, data, 'en', 'Europe/Moscow')
  assert.match(doc, /13:46:43/)
  assert.match(doc, /&lt;script&gt;/)
  assert.match(doc, /&lt;svg onload=&quot;/)
  assert.match(doc, /PCMA\/8000/)
  assert.match(doc, /00:00/)
  assert.match(doc, /default-src 'none'/)
  assert.doesNotMatch(doc, /private|<script|<img|<svg|<iframe|<link|<a\s/i)
  const ru = reportHtml(leg, [], '', data, 'ru', 'UTC')
  assert.match(ru, /Отчёт о проблеме/)
  assert.match(ru, /10:46:43/)
  assert.doesNotMatch(ru, /192\.0\.2|123|INVITE|PCMA|011/)
})

test('masked previews load only technical sections and export one offline HTML file', async () => {
  const paths:string[] = []
  const record = { ...leg, caller:'****01', called:'****02' }
  const request = async (url: RequestInfo | URL) => {
    const path = new URL(String(url), 'https://example.test')
    assert.equal(path.searchParams.get('date'),key.calldate)
    paths.push(path.pathname.split('/').at(-1)!)
    if (path.pathname.endsWith('/record')) {
      assert.equal(path.searchParams.get('report'),'1')
      return Response.json(record)
    }
    if (path.pathname.endsWith('/legs')) return Response.json({
      matches:[{ ...leg, caller:'****1234', called:'123456789', reason:'header' }], candidates:[], limited:false,
    })
    return new Response(null,{status:404})
  }
  const result = await reportPreview(key,['basic','sip','wav','pcap','media','quality','legs'],signal,()=>{},'last2',request,{revision:2})
  assert.deepEqual(paths,['record','rtp','rtcp-summary','legs','quality'])
  assert.deepEqual(result.sections,['basic','media','quality','legs'])
  assert.deepEqual(result.files,[])
  const html = reportHtml(result.record,result.sections,'private comment',result,'en','UTC','last2')
  assert.match(html,/Numbers masked/)
  assert.match(html,/\*\*\*\*01/)
  assert.doesNotMatch(html,/1234|private|SDP|PCAP|WAV/)
  const ru = reportHtml(result.record,result.sections,'private comment',result,'ru','UTC','hidden')
  assert.match(ru,/Номера скрыты/)
  assert.doesNotMatch(ru,/\*{4}\d|private/)
  const zip = Buffer.from(await (await reportZip(html,result.files)).arrayBuffer())
  assert.ok(zip.includes(html) && zip.includes('report.html'))
  assert.equal(zip.readUInt16LE(zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]))+10),1)
})

test('denied export or a mismatched CDR stops preview before any media request', async () => {
  for (const response of [new Response(null,{status:403}),Response.json({ ...key, ID:'8' }),Response.json({ ...key, calldate:'other' })]) {
    let reads=0
    await assert.rejects(reportPreview(key,['media','quality','legs'],signal,()=>{},'hidden',async () => {
      reads++
      return response
    }))
    assert.equal(reads,1)
  }
})

test('MOS placeholders of the sensor are not reported as scores', () => {
  const html = reportHtml({ ...leg, a_mos_min_mult10:0, b_mos_min_mult10:255 }, ['media'], '', empty(), 'en', 'UTC')
  assert.match(html, /A → B — · B → A —</)
  assert.match(reportHtml(leg, ['media'], '', empty(), 'en', 'UTC'), /A → B 4\.2 · B → A —</)
})

test('a call without any SIP response is reported with a dash, not with code 0', () => {
  const sip = (code: number | null) => /data-label="SIP">([^<]*)</.exec(
    reportHtml({ ...leg, lastSIPresponseNum:code } as CallRecord, ['basic'], '', empty(), 'en', 'UTC'))?.[1]
  assert.equal(sip(200), '200')
  assert.equal(sip(0), '—')
  assert.equal(sip(null), '—')
})

const capture = Buffer.from('d4c3b2a1020004000000000000000000ffff00000100000000000000000000000200000002000000abcd','hex')
const headers = { 'x-cdr-ip-revision':'2', 'content-length':String(capture.length) }

test('report binds the PCAP to the selected revision and labels only the attachment in both languages', async () => {
  const paths:string[]=[]
  const request:typeof fetch = async (input,init) => {
    const url = new URL(String(input),'https://example.test')
    paths.push(url.pathname)
    if (url.pathname.endsWith('/record')) return Response.json(leg)
    assert.equal(url.searchParams.get('date'),key.calldate)
    assert.equal(url.searchParams.get('revision'),'2')
    assert.equal(init?.redirect,'error')
    return new Response(capture,{headers:{...headers,'x-cdr-missing':'SIP'}})
  }
  const data = await reportPreview(key,['basic','pcap'],signal,()=>{},undefined,request,{revision:2})
  assert.deepEqual(paths,['/api/calls/7/record','/api/calls/7/pcap-ip'])
  assert.equal(data.pcapIpRevision,2)
  assert.equal(data.files[0]?.name,'cdr-7-20261217-104643Z-ip.pcap')
  assert.match(data.warnings[0]!.message,/SIP/)
  const en = reportHtml(leg,data.sections,'',data,'en','UTC')
  assert.match(en,/PCAP with replaced IPs · Version 2/)
  assert.match(en,/192\.0\.2\.1/)
  assert.match(en,/WAV attachments retain audio/)
  const ru = reportHtml(leg,data.sections,'',data,'ru','UTC')
  assert.match(ru,/PCAP с заменой IP · Версия 2/)
  const bytes = Buffer.from(await (await reportZip(en,data.files)).arrayBuffer())
  assert.ok(bytes.includes(capture) && bytes.includes('-ip.pcap') && !bytes.includes('104643Z.pcap'))
  await collectReport(key,['basic'],signal,()=>{},request,{revision:2})
  await assert.rejects(collectReport(key,['pcap'],signal,()=>{},request,{revision:0}),/revision/)
  assert.equal(paths.length,2)
})

test('no original PCAP in the report on denied, stale, truncated or unconfirmed replacement', async () => {
  for (const response of [
    ...[403,409,415,422].map(status=>new Response(capture,{status})),
    new Response(capture,{status:206,headers}),
    new Response(capture), new Response(capture,{headers:{...headers,'x-cdr-ip-revision':'1'}}),
    new Response(capture,{headers:{...headers,'content-length':'100'}}),
    new Response(capture.subarray(0,-1),{headers:{...headers,'content-length':'41'}}),
  ]) {
    const paths:string[]=[]
    const data = await collectReport(key,['pcap'],signal,()=>{},async input=>{
      paths.push(String(input))
      return response
    },{revision:2})
    assert.equal(paths.length,1)
    assert.match(paths[0]!,/\/pcap-ip\?/)
    assert.deepEqual(data.files,[])
    assert.equal(data.pcapIpRevision,undefined)
    const html = reportHtml(leg,['pcap'],'',data,'en','UTC')
    assert.match(html,/PCAP with replaced IPs/)
    assert.doesNotMatch(html,/Version 2/)
    const zip = Buffer.from(await (await reportZip(html,data.files)).arrayBuffer())
    assert.ok(!zip.includes(capture.subarray(0,24)) && !zip.includes('.pcap'))
  }
})

test('RTCP summary keeps the units of the CDR columns', () => {
  const data = empty()
  // Only the average jitter and the round trip are stored multiplied by ten.
  data.rtcp = { sides:[{ direction:4, lost:3, fraction:20, maxFraction:8, jitter:125, peak:37, roundTrip:456, maxRoundTrip:789 }],
    streams:[] } as unknown as ReportData['rtcp']
  const html = reportHtml(leg,['media'],'',data,'en','UTC')
  assert.match(html, /data-label="Avg\. \/ max\. jitter, ms">12\.5 \/ 37</)
  assert.match(html, /data-label="Avg \/ max RTT, ms">45\.6 \/ 78\.9</)
})

test('chart preserves isolated samples and zero loss without exporting packet data', () => {
  const data = empty()
  const sample = { second:1797504403, resets:0, received:50, lost:0, jitter:1.75, variation:null }
  data.quality = { reports:[], limited:false, partial:false, skipped:0, streams:[
    { direction:4, ssrc:12345, payload:8, source:'privateIP', destination:'privateIP', sport:5, dport:7,
      samples:[sample, { ...sample, second:sample.second+3 }] }
  ] }
  const html = reportHtml(leg,['quality'],'',data,'ru','UTC')
  assert.equal(html.match(/<svg/g)?.length, 2)
  assert.equal(html.match(/h1 M/g)?.length, 2)
  assert.match(html,/1,75/)
  assert.doesNotMatch(html, /private|NaN|Infinity/)
})

test('report requests only selected endpoints, records partial files, never substitutes corrupted or unavailable data', async () => {
  const paths:string[] = []
  const request = async (url: RequestInfo | URL) => {
    const path = new URL(String(url), 'https://example.test')
    assert.equal(path.searchParams.get('date'),key.calldate)
    paths.push(path.pathname)
    if (path.pathname.endsWith('/audio')) return new Response('broken')
    if (path.pathname.endsWith('/pcap')) {
      const buf = Buffer.alloc(42)
      buf.set([0xd4,0xc3,0xb2,0xa1,2,0,4,0])
      buf.writeUInt32LE(65535,16); buf.writeUInt32LE(1,20)
      buf.writeUInt32LE(2,32); buf.writeUInt32LE(2,36)
      return new Response(buf,{headers:{'X-CDR-Missing':'RTP'}})
    }
    return new Response(null,{status:404})
  }
  const basic = await collectReport(key,['basic','media'],signal,()=>{},request)
  assert.deepEqual(paths,['/api/calls/7/rtp','/api/calls/7/rtcp-summary'])
  assert.equal(basic.files.length,0)
  assert.equal(basic.warnings.length,2)
  const data = await collectReport(key,['wav','pcap'],signal,()=>{},request)
  assert.equal(data.files.length,1)
  assert.equal(data.warnings.length,2)
  const html = reportHtml(leg,['wav','pcap'],'',data,'en','UTC')
  const zip = Buffer.from(await (await reportZip(html,data.files)).arrayBuffer())
  assert.ok(zip.includes(html))
  assert.ok(zip.includes('report.html') && zip.includes('cdr-7-20261217-104643Z.pcap'))
  assert.ok(!zip.includes('.wav') && !zip.includes('broken'))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(collectReport(key,['sip'],controller.signal,()=>{},request), { name:'AbortError' })
})
