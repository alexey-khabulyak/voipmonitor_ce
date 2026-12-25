import type { SipFlow, SipMessage } from '../../shared/sipFlow.ts'

function escapeText(text:string) {
  return text.replace(/[\u0000-\u001f]/g,' ').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
}

function endpoint(address:string) {
  const pos=address.lastIndexOf(':')
  return pos<0 ? {ip:address,port:''} : {ip:address.slice(0,pos),port:address.slice(pos+1)}
}

// Use only the sanitised request line. Never copy URI passwords, parameters,
// header continuations or message bodies into a brief response.
function summary(m:SipMessage) {
  if(m.code!==null) return m.label
  const line=m.headers.split('\n',1)[0]!
  const target=/^[A-Z][A-Z0-9._+-]{0,31} (\S+) SIP\/2\.0$/.exec(line)?.[1]
  if(!target) return m.method
  const uri=target.split(/[;?]/,1)[0]!
  if(!/^sips?:(?:[^@:\s<>]+@)?(?:[\w.-]+|\[[a-f\d:]+\])(?::\d+)?$/i.test(uri)) return m.method
  return m.method+' '+uri
}

function briefRows(flow:SipFlow) {
  const start=flow.messages[0]?.time??0
  return flow.messages.map((m,i)=>{
    const from=endpoint(m.from), to=endpoint(m.to)
    const packet_len=m.wireLength==null?'':String(m.wireLength)
    const cseq=m.cseq==null?'':' CSeq: '+m.cseq+' '+m.method
    return {
      num:String(m.frameNumber??i+1),time:(m.time-start)/1e6,
      src:from.ip,dst:to.ip,srcip:from.ip,dstip:to.ip,srcport:from.port,dstport:to.port,
      packet_len,cseq,direction:'-->',protocol:m.sdp?'SIP/SDP':'SIP',spec_type:null,
      msg:summary(m)+(packet_len?' len:'+packet_len:'')+cseq,type:m.code===null?'request':'other',
    }
  })
}

export function webSipHistory(flow:SipFlow,action:'brief_data'|'brief'|'getMSC') {
  const results=briefRows(flow)
  if (action==='brief_data') {
    // Preserve the existing microsecond timestamps for clients of the first WebUI API.
    const messages=flow.messages.map(({time,from,to,transport,label,method,code,cseq,repeated,truncated})=>
      ({time,from,to,transport,label,method,code,cseq,repeated,truncated}))
    return {results,total:results.length,errors:{},success:true,messages,partial:flow.partial,limited:flow.limited,skipped:flow.skipped}
  }
  if (action==='brief') {
    const rows=results.map(r=>'<tr><td>'+r.time+'</td><td>'+escapeText(r.src)+
      '</td><td align="center">--&gt;</td><td>'+escapeText(r.dst)+'</td><td>'+escapeText(r.msg)+'</td></tr>')
    return '<!doctype html><meta charset="utf-8"><title>SIP</title><table><thead><tr><th>Time [s]</th><th>Caller IP</th><th>Direction</th><th>Called IP</th><th>SIP Message</th></tr></thead><tbody>'+rows.join('')+'</tbody></table>'
  }
  const peers=[...new Set(results.flatMap(r=>[r.src,r.dst]))]
  const positions=new Map(peers.map((peer,i)=>[peer,100+i*600]))
  const height=results.length*52+52
  const width=Math.max(800,(peers.length-1)*600+200)
  const axes=peers.map(p=>'<text x="'+positions.get(p)+'" y="23">'+escapeText(p)+'</text><path d="M'+positions.get(p)+' 34 V'+height+'" stroke="#a1afc5"/>')
  const rows=results.map((r,i)=>{
    const a=positions.get(r.src)!, b=positions.get(r.dst)!, y=62+i*52
    const code=flow.messages[i]!.code
    const color=code && code>=400?'#b63737':code?'#107767':'#255ea8'
    const self=a===b
    const direction=a<=b?1:-1
    const bend=a===width-100?-1:1
    const line=self?'h'+(80*bend)+' v14 h'+(-80*bend):'H'+b
    const mid=self?a+300*bend:(a+b)/2
    const text=r.msg.length>62?r.msg.slice(0,59)+'...':r.msg
    return '<path d="M'+a+' '+y+' '+line+'" stroke="'+color+'" fill="none" marker-end="url(#tip)"/>'+
      '<text x="'+mid+'" y="'+(y-5)+'">'+escapeText(text)+' ['+r.time.toFixed(2)+'s]</text>'+
      '<text x="'+(a+(self?-bend:direction)*30)+'" y="'+(y+12)+'">'+escapeText(r.srcport)+'</text>'+
      '<text x="'+(b+(self?-bend*2:-direction)*30)+'" y="'+(y+(self?26:12))+'">'+escapeText(r.dstport)+'</text>'
  })
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+
    '" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#24354a"><rect width="100%" height="100%" fill="white"/>'+
    '<defs><marker id="tip" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z"/></marker></defs>'+
    axes.join('')+rows.join('')+'</svg>'
}
