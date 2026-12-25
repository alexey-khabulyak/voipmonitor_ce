import { deflateSync } from 'node:zlib'
import { frameData } from '../../shared/sipFrame.ts'
import { capture,Invalid,Missing,TooLarge,Unsupported } from './capture.ts'
import { decodeT4 } from './t4.ts'

type Page=ReturnType<typeof decodeT4>
function pdf(pages:Page[]) {
  // Construct a fresh bitmap-only PDF. No SIP strings or capture data become PDF syntax.
  const chunks:Buffer[]=[Buffer.from('%PDF-1.4\n')]
  const offsets=[0]
  let size=chunks[0]!.length
  function push(data:Buffer|string) {
    const bytes=Buffer.isBuffer(data)?data:Buffer.from(data)
    chunks.push(bytes)
    size+=bytes.length
  }
  function object(value:string,stream?:Buffer) {
    offsets.push(size)
    push(offsets.length-1+' 0 obj\n<< '+value)
    if(stream) {
      push(' /Length '+stream.length+' >>\nstream\n')
      push(stream)
      push('\nendstream')
    } else push(' >>')
    push('\nendobj\n')
  }
  object('/Type /Catalog /Pages 2 0 R')
  object('/Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+3*i)+' 0 R').join(' ')+']')
  for(const [i,page] of pages.entries()) {
    const image=4+i*3
    const height=Math.max(1,Math.round(595*page.height/page.width))
    object('/Type /Page /Parent 2 0 R /MediaBox [0 0 595 '+height+'] /Resources << /XObject << /F '+image+
      ' 0 R >> >> /Contents '+(image+1)+' 0 R')
    object('/Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0] /Width '+
      page.width+' /Height '+page.height+' /Filter /FlateDecode',deflateSync(page.pixels))
    object('',Buffer.from('q 595 0 0 '+height+' 0 0 cm /F Do Q'))
  }
  const start=size
  push('xref\n0 '+offsets.length+'\n0000000000 65535 f \n')
  for (const offset of offsets.slice(1)) push(String(offset).padStart(10,'0')+' 00000 n \n')
  push('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n')
  return Buffer.concat(chunks,size)
}

// ITU-T T.38 UDPTL. Secondary IFPs follow the primary in descending sequence order.
function ifpAt(data:Buffer,pos:number) {
  const n=data[pos++]
  if(n==null || n>=192 || (n>=128 && pos===data.length)) return
  const size=n<128?n:((n&63)<<8)+data[pos++]!
  if(!size || pos+size>data.length) return
  return {end:pos+size,bytes:data.subarray(pos,pos+size)}
}

// When a secondary is truncated, only trust the primary if it decodes
// completely as T.4. A plausible first byte alone can also be part of RTP.
function completeFragment(ifp:Buffer) {
  if((ifp[0]!&0xe0)!==0xc0 || !ifp[1] || ifp[1]>ifp.length-2) return false
  try {
    let count=0
    for(const _ of fields(ifp)) count++
    return count===ifp[1]
  } catch { return false }
}

// A reused audio port may still carry RTP. Its sequence number can look like
// an IFP length, so validate the recovery section before touching any stream.
function udptl(data:Buffer) {
  const primary=ifpAt(data,2)
  if(!primary) return
  const ifp=primary.bytes
  // A root T.38 type without the optional data field occupies one octet.
  if(!(ifp[0]!&0xa0) && ifp.length!==1) return
  let pos=primary.end
  const recovery=data[pos++]
  if(recovery===0x80) {
    // FEC has a length-prefixed span followed by parity blocks. Use only the primary.
    const length=data[pos++]
    if(!length || length>127) return
    pos+=length
  } else if(recovery!==0) return
  const count=data[pos++]
  if(count==null || count>=128) return
  const copies:Buffer[]=[]
  for(let i=0;i<count;i++) {
    const copy=ifpAt(data,pos)
    if(!copy) {
      // A damaged secondary must not discard an intact T.4 fragment. A late
      // primary can still fill the gap, otherwise drain() rejects the page.
      if(recovery===0 && i===count-1 && completeFragment(ifp))
        return {primary:ifp,copies}
      return
    }
    if(recovery===0) copies.push(copy.bytes)
    pos=copy.end
  }
  if(pos===data.length) return {primary:ifp,copies}
}

// Keep a rolling window per direction. Unwrap the 16-bit sequence number
// relative to the newest packet, including when the first packet arrived late.
const windowSize=128
type Fragment={primary?:Buffer,backup?:Buffer,order:number}
type Stream={
  highest:number, next:number, pending:Map<number,Fragment>,
  parts:Buffer[], bytes:number, lastPage:number
}

function queue(stream:Stream,seq:number,packet:NonNullable<ReturnType<typeof udptl>>,order:number) {
  const delta=((seq-stream.highest+32768)&65535)-32768
  const index=stream.highest+delta
  if(delta<=-windowSize || stream.pending.get(index)?.primary) return 0
  let added=packet.primary.length
  // Secondary IFPs cover the preceding sequences in reverse order. Keep the
  // first valid copy, but allow a late primary to fill a missing/truncated one.
  for(let i=1;i<=packet.copies.length && index-i>=stream.next;i++) {
    if(!stream.pending.has(index-i)) {
      const backup=Buffer.from(packet.copies[i-1]!)
      stream.pending.set(index-i,{backup,order})
      added+=backup.length
    }
  }
  const fragment=stream.pending.get(index)??{order}
  fragment.primary=Buffer.from(packet.primary)
  stream.pending.set(index,fragment)
  stream.highest=Math.max(stream.highest,index)
  stream.next=Math.min(stream.next,index)
  return added
}

// T.30 TCF is 1.5 s of zeros (±10%). Gateways may leave carrier bits
// at either edge of training. Never ignore a short or fragmented zero run.
function training(data:Buffer,modem:number) {
  if(data.every(b=>b===0)) return true
  const rate=[0,2400,4800,7200,9600,7200,9600,12000,14400][modem]!
  const expected=rate*1.5/8
  if(data.length<expected*0.9 || data.length>expected*1.1+256) return false
  let start=0
  while(start<128 && data[start]===0xff) start++
  let end=start
  while(data[end]===0) end++
  return end-start>=expected*0.9 && end-start<=expected*1.1 && data.length-end<=128
}

function* fields(ifp:Buffer) {
  if((ifp[0]!&0xe0)!==0xc0 || ifp.length<3) return
  const modem=(ifp[0]!>>1)&15
  if(!modem || modem>8) return
  let pos=2
  for(let i=0;i<ifp[1]!;i++) {
    if(pos>=ifp.length) throw new Invalid()
    const field=ifp[pos++]!
    // T.38 v0 and v1+ use different shifts for the field type.
    const tag=field&127
    const end=tag===0x70 || tag===0x38
    if(!end && tag!==0x60 && tag!==0x30) throw new Unsupported('Expected non-ECM T.4')
    let data:Buffer|undefined
    if(field&128) {
      const length=ifp.readUInt16BE(pos)+1
      pos+=2
      if(pos+length>ifp.length) throw new Invalid()
      data=ifp.subarray(pos,pos+length)
      pos+=length
    }
    yield {data,end,modem}
  }
  if(pos!==ifp.length) throw new Invalid()
}

export function faxPdf(sip:Iterable<Buffer>,media:Iterable<Buffer>) {
  const ports=new Map<number,number>()
  for(const {record,time} of capture(sip).packets) {
    const message=frameData(record.subarray(16))?.bytes.toString('latin1')
    if(!message) continue
    for(const m of message.matchAll(/^m=image[ \t]+(\d{1,5})[ \t]+udptl[ \t]+t38\b/gim)) {
      const port=Number(m[1])
      if(port && port<=65535) ports.set(port,Math.min(time,ports.get(port)??Infinity))
    }
  }
  if(!ports.size) throw new Missing('No T.38 negotiation')
  const pages:{page:Page,order:number}[]=[]
  const streams=new Map<string,Stream>()
  let total=0,pixels=0,order=0,queuedBytes=0

  function drain(stream:Stream,until:number) {
    while(stream.next<=until) {
      const index=stream.next++
      const fragment=stream.pending.get(index)
      if(!fragment) {
        if(stream.bytes) throw new Invalid('Missing UDPTL packet')
        // Jump over long gaps outside a page without scanning empty sequences.
        stream.next=Math.min(until+1,...stream.pending.keys())
        continue
      }
      stream.pending.delete(index)
      queuedBytes-=(fragment.primary?.length??0)+(fragment.backup?.length??0)
      // A recovered copy stands in for a lost packet anywhere, including the
      // first fragment of a page. A copy exists only if it arrived first.
      const part=fragment.backup ?? fragment.primary
      if(!part) continue
      for(const field of fields(part)) {
        if(field.data) {
          total+=field.data.length
          stream.bytes+=field.data.length
          if(total>32*1024*1024 || stream.bytes>8*1024*1024 || stream.parts.length>=100000) throw new TooLarge()
          stream.parts.push(field.data)
        }
        if(!field.end || !stream.bytes) continue
        const bytes=Buffer.concat(stream.parts,stream.bytes)
        stream.parts=[]
        stream.bytes=0
        if(training(bytes,field.modem)) continue
        const page=decodeT4(bytes)
        pixels+=page.pixels.length
        if(pages.length>=32 || pixels>32*1024*1024) throw new TooLarge()
        // Across directions use capture order, within one direction use UDPTL order.
        stream.lastPage=Math.max(stream.lastPage,fragment.order)
        pages.push({page,order:stream.lastPage})
      }
    }
  }
  for(const {record,time} of capture(media).packets) {
    const udp=frameData(record.subarray(16))
    if(!udp || udp.transport!=='UDP') continue
    const negotiated=[udp.from,udp.to].some(endpoint=>{
      const since=ports.get(Number(endpoint.split(':')[1]))
      return since!==undefined && time>=since
    })
    if(!negotiated) continue
    const packet=udptl(udp.bytes)
    if(!packet) continue
    const seq=udp.bytes.readUInt16BE()
    const key=udp.from+'>'+udp.to
    let stream=streams.get(key)
    if(!stream) {
      if(streams.size>=32) throw new TooLarge()
      stream={highest:seq,next:seq,pending:new Map(),parts:[],bytes:0,lastPage:0}
      streams.set(key,stream)
    }
    queuedBytes+=queue(stream,seq,packet,order++)
    if(queuedBytes>32*1024*1024) throw new TooLarge()
    drain(stream,stream.highest-windowSize)
  }
  for(const stream of streams.values()) {
    drain(stream,stream.highest)
    if(stream.bytes) throw new Invalid('Incomplete fax')
  }
  if(!pages.length) throw new Missing('No fax pages')
  return pdf(pages.sort((a,b)=>a.order-b.order).map(p=>p.page))
}
