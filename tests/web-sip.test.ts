import test from 'node:test'
import assert from 'node:assert/strict'
import { webSipHistory } from '../server/utils/web-sip.ts'
import type { SipFlow } from '../shared/sipFlow.ts'

test('brief SIP replies omit headers and bodies and escape SIP labels in HTML and MSC',()=>{
  const flow:SipFlow={partial:false,limited:false,skipped:0,messages:[
    {time:1000000,from:'10.0.0.1:5060',to:'10.0.0.2:5060',transport:'UDP',code:200,method:'INVITE',
     label:'200 <script>&',headers:'secret',body:'secret',repeated:false,truncated:false,cseq:'7',sdp:false},
  ]}
  for (const action of ['brief','brief_data','getMSC'] as const) {
    const value=webSipHistory(flow,action)
    assert.doesNotMatch(JSON.stringify(value),/secret/)
    if (typeof value==='string') {
      assert.match(value,/&lt;script&gt;&amp;/)
      assert.doesNotMatch(value,/<script>/)
      assert.match(value,action==='brief'?/<table>/:/<svg /)
    } else assert.equal(value.messages[0]?.method,'INVITE')
  }
})

test('brief_data mirrors the demo fields without leaking SIP credentials or losing the old envelope',()=>{
  const base={time:1700000000123456,from:'192.0.2.1:5060',to:'192.0.2.2:5061',transport:'UDP' as const,
    method:'INVITE',cseq:'1',repeated:false,truncated:false,body:'BODY-SECRET'}
  const flow:SipFlow={partial:true,limited:false,skipped:1,messages:[
    {...base,frameNumber:2,wireLength:740,sdp:true,code:null,label:'INVITE',
      headers:'INVITE sip:100@pbx.test:5061;extra=SECRET?data=HIDDEN SIP/2.0\nAuthorization: DIGEST'},
    {...base,frameNumber:3,wireLength:503,time:base.time+7889,from:base.to,to:base.from,sdp:false,
      code:100,label:'100 Trying',headers:'SIP/2.0 100 Trying\nTo: SECRET'},
    {...base,frameNumber:4,wireLength:500,code:null,sdp:false,label:'INVITE',time:base.time+1000000,
      headers:'INVITE sip:alice:PASS@pbx.test SIP/2.0'},
  ]}
  const data=webSipHistory(flow,'brief_data')
  if(typeof data==='string') throw Error()
  assert.equal(data.total,3)
  assert.equal(data.success,true)
  assert.deepEqual(data.errors,{})
  assert.equal(data.messages[0]?.time,base.time)
  assert.equal(data.partial,true)
  assert.equal(data.skipped,1)
  assert.deepEqual(data.results[0],{num:'2',time:0,src:'192.0.2.1',dst:'192.0.2.2',srcip:'192.0.2.1',
    dstip:'192.0.2.2',srcport:'5060',dstport:'5061',packet_len:'740',cseq:' CSeq: 1 INVITE',
    direction:'-->',protocol:'SIP/SDP',spec_type:null,msg:'INVITE sip:100@pbx.test:5061 len:740 CSeq: 1 INVITE',type:'request'})
  const reply=data.results[1]!
  assert.equal(reply.time,0.007889)
  assert.equal(reply.type,'other')
  assert.equal(reply.src,base.to.split(':')[0])
  assert.equal(reply.msg,'100 Trying len:503 CSeq: 1 INVITE')
  const html=String(webSipHistory(flow,'brief')), svg=String(webSipHistory(flow,'getMSC'))
  assert.match(html,/<th>Time \[s\]<\/th><th>Caller IP<\/th><th>Direction<\/th><th>Called IP<\/th><th>SIP Message<\/th>/)
  assert.match(html,/<td>0.007889<\/td><td>192.0.2.2<\/td>/)
  assert.match(svg,/100 Trying len:503 CSeq: 1 INVITE \[0\.01s\]/)
  assert.match(svg,/>5061<\/text>/)
  for(const output of [JSON.stringify(data),html,svg])
    assert.doesNotMatch(output,/SECRET|PASS|HIDDEN|DIGEST|Authorization|onClick|javascript:/i)
})

test('empty captures and same-IP messages produce valid summaries and a self arrow',()=>{
  const flow:SipFlow={partial:false,limited:false,skipped:0,messages:[]}
  const data=webSipHistory(flow,'brief_data')
  if(typeof data==='string') throw Error()
  assert.deepEqual(data.results,[])
  assert.equal(data.total,0)
  flow.messages.push({time:0,from:'192.0.2.1:5060',to:'192.0.2.1:5061',transport:'TCP',
    code:null,method:'OPTIONS',label:'OPTIONS',headers:'',body:'',repeated:false,truncated:false,cseq:null,sdp:false})
  const svg=String(webSipHistory(flow,'getMSC'))
  assert.match(svg,/h80 v14 h-80/)
  assert.doesNotMatch(svg,/undefined|NaN|null/)
  assert.equal(svg.split('192.0.2.1').length,2)
})
