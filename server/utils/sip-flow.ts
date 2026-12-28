import { createHash } from 'node:crypto'
import { frameData } from '../../shared/sipFrame.ts'
export { frameData } from '../../shared/sipFrame.ts'
import type { SipFlow, SipMessage } from '../../shared/sipFlow.ts'

export const maxSipBytes = 8 * 1024 * 1024
const maxMessages = 2000
export function sipUser(headers: string, to: boolean, required = false) {
  const name = to ? /^(?:to|t)\s*:/i : /^(?:from|f)\s*:/i
  const lines = headers.split('\n').filter(line => name.test(line))
  if (!lines.length && !required) return ''
  if (lines.length !== 1) return
  const value = lines[0]!.replace(name, '').trim()
  if (required && (value.includes('<') ? !/^[^<>]*<[^<>]+>\s*(?:;[^,<>]*)?$/.test(value) : value.includes(','))) return
  const uri = value.includes('<') ? /^[^<>]*<([^<>]+)>[^<>]*$/.exec(value)?.[1] : value
  if (uri && /^sips?:[^@\s<>]+$/i.test(uri)) return ''
  return /^sips?:([^@\s:;<>]+)(?::[^@\s]*)?@/i.exec(uri ?? '')?.[1]
}

// Restricted file and live capture paths require unambiguous transaction headers.
export function sipParties(packet: SipMessage) {
  const ids = packet.headers.match(/^(?:Call-ID|i)[ \t]*:/gim)
  const sequences = packet.headers.match(/^CSeq[ \t]*:/gim)
  const cseq = /^CSeq[ \t]*:[ \t]*(\d+)[ \t]+([a-z0-9._+-]+)[ \t]*$/im.exec(packet.headers)
  if (ids?.length !== 1 || sequences?.length !== 1 || !cseq || cseq[1] !== packet.cseq ||
      cseq[2]?.toUpperCase() !== packet.method || !/^(?:Call-ID|i):[ \t]*\S+[ \t]*$/im.test(packet.headers)) return
  const caller = sipUser(packet.headers,false,true)
  const called = sipUser(packet.headers,true,true)
  if (caller === undefined || called === undefined) return
  return { caller, called }
}

function decode(bytes: Buffer, transport: SipMessage['transport'], strict: boolean) {
  const end = bytes.indexOf('\r\n\r\n')
  if (end < 0) return
  const headers = bytes.toString('utf8', 0, end)
  const lines = headers.split('\r\n')
  // Reject ambiguous header boundaries before matching transaction fields.
  if (lines.some(line => /[\r\n\u0085\u2028\u2029]/.test(line))) return
  const start = lines.shift()!
  const request = /^([A-Z][A-Z0-9._+-]{0,31}) \S+ SIP\/2\.0$/.exec(start)
  const response = /^SIP\/2\.0 ([1-6]\d\d)(?: +(.*))?$/.exec(start)
  if (!request && !response) return
  let cseq: string | null = null
  let method = request?.[1] ?? ''
  let type: string | undefined
  let length: number | undefined
  let ambiguous = false
  for (const line of lines) {
    if (strict && (/^[ \t]/.test(line) || /[\u0000-\u0008\u000a-\u001f\u007f]/.test(line))) return
    // Keep continuations in the packet text, but never interpret them as separate fields.
    if (/^[ \t]/.test(line)) continue
    const colon = line.indexOf(':')
    if (colon < 1) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (name === 'cseq') {
      const match = /^(\d+)\s+([A-Z0-9._+-]{1,32})$/i.exec(value)
      if (match) {
        cseq = match[1]!
        method ||= match[2]!.toUpperCase()
      }
    }
    if (name === 'content-type' || name === 'c') {
      if (type !== undefined) ambiguous = true
      type = value.split(';')[0]!.trim().toLowerCase()
    }
    if (name === 'content-length' || name === 'l') {
      if (length !== undefined || !/^\d{1,9}$/.test(value)) return
      length = Number(value)
    }
  }
  if (transport === 'TCP' && length == null) return
  const size = end + 4 + (length ?? bytes.length - end - 4)
  const body = bytes.toString('utf8', end + 4, size)
  const sdp = !ambiguous && type === 'application/sdp' && method !== 'INFO' && /^v=0\r?\n/.test(body)
  // SDP accepts LF and CRLF, never a bare CR or a Unicode line separator.
  if (sdp && /\r(?!\n)|[\u0085\u2028\u2029]/.test(body)) return
  const code = response ? Number(response[1]) : null
  const label = response ? start.slice(8).trim() : method
  return { size, message: { code, method, label, cseq, headers, sdp, body, truncated: size > bytes.length } }
}

// Diagram only. Show malformed header text without trusting it for transaction matching.
function incompleteSip(bytes:Buffer) {
  const end=bytes.indexOf('\r\n\r\n')
  const head=bytes.toString('utf8',0,end<0?bytes.length:end)
  if(!/\r(?!\n)|(?<!\r)\n/.test(head)) return
  const start=head.split(/[\r\n]/,1)[0]!
  const response=/^SIP\/2\.0 ([1-6]\d\d)(?: |$)/.exec(start)
  const request=/^(INVITE|ACK|BYE|PRACK|UPDATE|CANCEL|INFO|REFER|NOTIFY|OPTIONS|REGISTER|MESSAGE|SUBSCRIBE|PUBLISH) \S+ SIP\/2\.0$/.exec(start)
  if(!response && !request) return
  return {size:bytes.length,message:{code:response?Number(response[1]):null,method:request?.[1]??'',
    label:response?.[1]??request![1]!,cseq:null,headers:head,sdp:false,body:'',truncated:true}}
}

// A SIP spool can itself contain media on sensors with mixed captures.
// A restricted download must be verifiable in full before sending its first byte.
export function isSipOnlyCapture(data:Buffer) {
  if(data.length>maxSipBytes) return false
  const flow=parseSipCapture(data,{strict:true})
  return !!flow?.messages.length && !flow.skipped && !flow.partial && !flow.limited
}

// Expect little-endian Ethernet PCAP. Keep complete messages preceding
// a corrupt tail, but explicitly flag omissions. No raw frame is sent to the UI.
type ParseOptions = { partial?: boolean, strict?: boolean, diagram?: boolean }
export function parseSipCapture(data: Buffer, { partial = false, strict = false, diagram = false }: ParseOptions = {}): SipFlow | null {
  if (data.length < 24 || data.readUInt32LE(0) !== 0xa1b2c3d4 || data.readUInt32LE(20) !== 1
    || data.readUInt16LE(4) !== 2 || data.readUInt16LE(6) !== 4) return null
  const rows: { message: SipMessage, hash: string }[] = []
  let skipped = 0
  let limited = false
  let frameNumber = 0
  type Start={frameNumber:number,wireLength:number,time:number}
  const pending=new Map<string,{data:Buffer,next:number,first:Start,parts:number}>()
  let pos = 24
  capture: while (pos < data.length) {
    if (pos + 16 > data.length) { partial = true; break }
    const sec = data.readUInt32LE(pos), usec = data.readUInt32LE(pos + 4)
    const length = data.readUInt32LE(pos + 8), wire = data.readUInt32LE(pos + 12)
    frameNumber++
    pos += 16
    if (usec >= 1000000 || length > wire || pos + length > data.length) { partial = true; break }
    if (strict && length !== wire) return null
    const frame = frameData(data.subarray(pos, pos + length), strict)
    pos += length
    if (!frame) { skipped++; continue }
    const { transport, from, to } = frame
    let bytes = frame.bytes
    const current={frameNumber,wireLength:wire,time:sec*1e6+usec}
    const stream=transport==='TCP' && !strict ? [frame.captureSource,from,to].join('/') : ''
    const saved=stream?pending.get(stream):undefined
    let first=current,parts=1,carry=0
    if(saved) {
      if(!bytes.length && !(frame.flags&7)) continue
      pending.delete(stream)
      const elapsed=current.time-saved.first.time
      if(!(frame.flags&6) && frame.sequence===saved.next && elapsed>=0 && elapsed<30000000 && saved.parts<64) {
        bytes=Buffer.concat([saved.data,bytes])
        first=saved.first
        carry=saved.data.length
        parts=saved.parts+1
      } else {
        skipped++
        partial=true
      }
    }
    const before = rows.length
    while (bytes.length) {
      if (bytes[0] === 13 && bytes[1] === 10) { bytes = bytes.subarray(2); continue }
      if (rows.length >= maxMessages) { limited = true; break capture }
      const result = decode(bytes, transport, strict) ?? (diagram && !strict ? incompleteSip(bytes) : undefined)
      // Keep at most one contiguous prefix per direction. Restricted file
      // validation still requires each individual frame to be self-contained.
      if(stream && !frame.truncated && !(frame.flags&5) && ((result?.message.truncated && result.size>bytes.length) ||
         (!result && bytes.indexOf('\r\n\r\n')<0))) {
        if(bytes.length<=262144 && pending.size<32) {
          pending.set(stream,{data:bytes,first,parts,next:(frame.sequence!+frame.bytes.length)>>>0})
        } else { limited=true; skipped++ }
        break
      }
      if (!result) { skipped++; break }
      const { message, size } = result
      message.truncated ||= frame.truncated
      partial ||= message.truncated
      const hash = createHash('sha256').update(bytes.subarray(0, size)).digest('hex')
      rows.push({ message: { ...message, ...first, from, to, transport, captureSource: frame.captureSource, repeated: false }, hash })
      if (strict && transport === 'UDP' && size !== bytes.length) return null
      if (transport === 'UDP') break
      bytes = bytes.subarray(size)
      if(carry && size>=carry) { first=current; parts=1; carry=0 }
    }
    if (strict && rows.length === before) return null
  }
  if(pending.size) { skipped+=pending.size; partial=true }
  rows.sort((a,b) => a.message.time - b.message.time)
  const seen = new Set<string>()
  const messages = rows.map(({ message, hash }) => {
    const key = [message.transport, message.from, message.to, hash].join('/')
    message.repeated = seen.has(key)
    seen.add(key)
    return message
  })
  return { messages, skipped, partial, limited }
}
