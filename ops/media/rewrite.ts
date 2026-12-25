import { isIPv4 } from 'node:net'
import { dotted, ipNumber, rangeLookup, type IpRange } from '../../shared/ipRanges.ts'
import { Invalid, TooLarge, Unsupported } from './capture.ts'
import { controlBlocks, truncatedRtp } from './metrics.ts'

export class AddressMap {
  readonly cache = new Map<number,number>([[0,0]])
  private targets = new Set<number>()
  private possibleVersions = new Set<number>()
  private lookup: ReturnType<typeof rangeLookup>

  constructor(ranges: IpRange[]) {
    if (!ranges.length) throw new Invalid()
    // A matched address that maps to itself still needs redaction in PCAP.
    this.lookup = rangeLookup(ranges,0)
  }

  address(ip: number) {
    const cached = this.cache.get(ip)
    if (cached !== undefined) return cached
    if (this.cache.size >= 65536) throw new TooLarge()
    const target = this.lookup(ip) ?? 0
    // A replacement may not expose another host's original address.
    if (this.targets.has(ip) || (target && this.cache.has(target))) throw new Unsupported()
    this.cache.set(ip,target)
    this.targets.add(target)
    return target
  }

  // A product version can also be the literal address of a phone. Prefer
  // packet addresses and configured ranges, including hosts seen later.
  prepareReplay() {
    for (const ip of this.possibleVersions) {
      if (!this.cache.has(ip)) continue
      this.possibleVersions.clear()
      return true
    }
    return false
  }

  batchPairs() {
    const pairs = [...this.cache]
    // The batch checks output addresses against other legs' source IPs.
    // Zero denotes no source for a number preserved in a product header.
    for (const ip of this.possibleVersions) pairs.push([0,ip])
    return pairs
  }

  version(value: string) {
    const candidates: number[] = []
    const parts = value.split('.')
    for (let i=0; i+4<=parts.length; i++) {
      const candidate = parts.slice(i,i+4).join('.')
      // A four-digit release year can also contain an address after a counter (M9).
      const suffixes = parts[i]!.length === 4 ? [1,2,3] : [0]
      for (const skip of suffixes) {
        const address = candidate.slice(skip)
        if (!isIPv4(address)) continue
        const ip = ipNumber(address)
        if (!ip) continue
        if (this.cache.has(ip) || this.lookup(ip) !== undefined) {
          const target = this.address(ip)
          return !skip && parts.length === 4 ? dotted(target) : '0.0.0.0'
        }
        candidates.push(ip)
      }
    }
    for (const ip of candidates) this.possibleVersions.add(ip)
    if (this.possibleVersions.size > 65535) throw new TooLarge()
    return value
  }

  replace(text: string) {
    return text.replace(/(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g, value => {
      if (!isIPv4(value)) throw new Invalid()
      return dotted(this.address(ipNumber(value)))
    })
  }

  // A counter in front of an IPv4 address hides its first octet boundary.
  // Prefer known hosts, then explicit rewrite rules. Never return an
  // unresolved identifier verbatim just because this is its first packet.
  unglue(text: string) {
    return text.replace(/(?<!\d)\d{4,}(?:\.\d{1,3}){3}(?!\d)/g, value => {
      const dot = value.indexOf('.')
      let longest: { ip: number, prefix: string } | undefined
      for (const digits of [3,2,1]) {
        const candidate = value.slice(dot-digits)
        if (!isIPv4(candidate)) continue
        const ip = ipNumber(candidate)
        const prefix = value.slice(0,dot-digits)
        const target = this.cache.get(ip)
        if (target !== undefined) return prefix + dotted(target)
        longest ??= { ip, prefix }
      }
      if (longest && this.lookup(longest.ip) !== undefined) return longest.prefix + dotted(this.address(longest.ip))
      return '0.0.0.0'
    })
  }
}

const credentials = new Set(['authorization','proxy-authorization','authentication-info',
  'proxy-authentication-info','proxy-authenticate','www-authenticate'])

// Remove only standalone six-octet identifiers. Never carve a MAC out of
// an IPv6 literal or allow a second, unsupported address through with it.
const mac = /(?<![a-z0-9:.])(?:[a-f0-9]{2}:){5}[a-f0-9]{2}(?![a-z0-9:.])/gi
function clearMacs(text: string) {
  const rest = text.replace(mac,'')
  if (/\bIP6\b|::|\[[0-9a-f:]*:|(?:[0-9a-f]{0,4}:){3}/i.test(rest)) throw new Unsupported()
  return rest === text ? text : text.replace(mac,'00:00:00:00:00:00')
}

// RFC 3261 product/version plus the common "Phone 1.2.3.4" form. Only the
// version token is special. Comments, host parameters and ports stay in scope.
const productVersion = /^((?:user-agent|server)[ \t]*:[ \t]*(?!(?:ip|ipv4|host|address|addr)\b)[a-z][a-z0-9_+-]*(?:[ \t]*\/[ \t]*|[ \t]+)v?)(\d{1,4}(?:\.\d{1,6}){3,4})(?=$|[ \t(;])/i

function rewriteSip(data: Buffer, mapping: AddressMap) {
  // Latin-1 keeps bytes intact even for UTF-8 names and non-ASCII SDP.
  const text = data.toString('latin1')
  const split = text.indexOf('\r\n\r\n')
  if (split < 0 || /[\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)|(?<!\r)\n/.test(text)) throw new Unsupported()
  const [line,...fields] = text.slice(0,split).split('\r\n')
  let body = text.slice(split+4)
  if (!line || !/^(?:[A-Z][A-Z0-9._+-]* \S+ SIP\/2\.0|SIP\/2\.0 [1-6]\d\d(?: .*)?)$/.test(line)) throw new Unsupported()
  const headers = [clearMacs(line)]
  let length: number | undefined, content: string | undefined
  for (const field of fields) {
    const colon = field.indexOf(':')
    const key = field.slice(0,colon).replace(/[ \t]+$/,'').toLowerCase()
    const value = field.slice(colon+1)
    if (colon < 1 || !/^[a-z0-9.!%*_+~'\x60-]+$/.test(key)) throw new Unsupported()
    if (key === 'l' || key === 'content-length') {
      if (length !== undefined || !/^[ \t]*\d{1,6}[ \t]*$/.test(value)) throw new Invalid()
      length = Number(value)
      continue
    }
    if (key === 'c' || key === 'content-type') {
      if (content !== undefined) throw new Invalid()
      content = value.split(';',1)[0]!.trim().toLowerCase()
    }
    if (['e','content-encoding','content-transfer-encoding','transfer-encoding'].includes(key)) throw new Unsupported()
    if (!credentials.has(key)) headers.push(field.slice(0,colon+1)+clearMacs(value))
  }
  if (length !== undefined && length !== body.length) throw new Invalid()
  if (body && (content !== 'application/sdp' || !body.startsWith('v=0\r\n'))) throw new Unsupported()
  body = mapping.replace(clearMacs(body))
  // Learn the addresses of the entire message before deciding on versions
  // and numeric prefixes. Do not feed a replacement through the map twice.
  const lines = headers.map(header => {
    const product = productVersion.exec(header)
    return { product, rest:mapping.replace(header.slice(product?.[0].length ?? 0)) }
  })
  const head = lines.map(({product,rest}) => {
    const prefix = product ? product[1]! + mapping.version(product[2]!) : ''
    return prefix + mapping.unglue(rest)
  }).join('\r\n')
  body = mapping.unglue(body)
  return Buffer.from(head+'\r\nContent-Length: '+body.length+'\r\n\r\n'+body,'latin1')
}

function redactControl(kind: number, count: number, content: Buffer) {
  if (kind === 200 || kind === 201) return content.subarray(0,(kind === 200 ? 24 : 4)+count*24)
  if (kind === 203) {
    const end = count*4
    if (content.length < end || (content.length > end && end+1+content[end]! > content.length)) throw new Invalid()
    return content.subarray(0,end)
  }
  if (kind !== 202) throw new Unsupported()
  // SDES keeps only the source and an anonymous CNAME based on its SSRC.
  const result = Buffer.alloc(count*16)
  let pos = 0
  for (let i = 0; i < count; i++) {
    if (pos+4 >= content.length) throw new Invalid()
    const source = content.subarray(pos,pos+4)
    source.copy(result,i*16)
    result.writeUInt16BE(0x108,i*16+4)
    result.write(source.toString('hex'),i*16+6,'ascii')
    pos += 4
    while (pos < content.length && content[pos]) {
      if (pos+2 > content.length) throw new Invalid()
      pos += 2+content[pos+1]!
    }
    if (pos >= content.length) throw new Invalid()
    pos = (pos+4) & ~3
  }
  if (pos !== content.length) throw new Invalid()
  return result
}

export function redactMedia(data: Buffer) {
  if (data.length < 4 || data[0]! >> 6 !== 2) throw new Unsupported()
  if (data[1]! >= 192 && data[1]! <= 223) {
    const output: Buffer[] = []
    for (const part of controlBlocks(data).parts) {
      const content = redactControl(part.kind,part.count,part.content)
      const header = Buffer.from([128|part.count,part.kind,0,0])
      header.writeUInt16BE(content.length/4,2)
      output.push(header,content)
    }
    return Buffer.concat(output)
  }
  if (data.length < 12) throw new Invalid()
  let offset = 12+4*(data[0]! & 15)
  if (data[0]! & 16) {
    if (offset+4 > data.length) throw new Invalid()
    offset += 4+4*data.readUInt16BE(offset+2)
  }
  const pad = data[0]! & 32 ? data[data.length-1]! : 0
  if (offset+pad > data.length || ((data[0]! & 32) && !pad)) throw new Invalid()
  const output = Buffer.alloc(data.length)
  output[0] = 128
  data.copy(output,1,1,12)
  return output
}

function checksum(data: Buffer) {
  let total = 0
  for (let i = 0; i < data.length; i += 2) total += (data[i]! << 8) + (data[i+1] ?? 0)
  while (total > 65535) total = (total & 65535) + (total >>> 16)
  return 65535-total
}

export function rewriteFrame(record: Buffer, sip: boolean, mapping: AddressMap) {
  const frame = record.subarray(16)
  const wireLength = record.readUInt32LE(12)
  if (frame.length < 14 || wireLength < frame.length || record.readUInt32LE(8) !== frame.length ||
      (sip && wireLength !== frame.length)) throw new Invalid()
  let start = 14
  while (start < 22 && start <= frame.length && [0x8100,0x88a8].includes(frame.readUInt16BE(start-2))) start += 4
  if (frame.length < start+28 || frame.readUInt16BE(start-2) !== 0x800) throw new Unsupported()
  const ip = Buffer.from(frame.subarray(start,start+20))
  const udp = Buffer.from(frame.subarray(start+20,start+28))
  const length = ip.readUInt16BE(2)
  if (ip[0] !== 0x45 || ip[9] !== 17 || ip.readUInt16BE(6) & ~0x4000) throw new Unsupported()
  if (length < 28 || start+length > wireLength || udp.readUInt16BE(4) !== length-20) throw new Invalid()
  for (const pos of [12,16]) ip.writeUInt32BE(mapping.address(ip.readUInt32BE(pos)),pos)
  const data = wireLength !== frame.length
    ? truncatedRtp(frame,wireLength,start+20,start+length)
    : frame.subarray(start+28,start+length)
  const payload = sip ? rewriteSip(data,mapping) : redactMedia(data)
  if (payload.length+28 > 65535) throw new Unsupported()
  ip.writeUInt16BE(payload.length+28,2)
  ip.writeUInt16BE(0,10)
  ip.writeUInt16BE(checksum(ip),10)
  udp.writeUInt16BE(payload.length+8,4)
  udp.writeUInt16BE(0,6)
  const sum = checksum(Buffer.concat([ip.subarray(12),Buffer.from([0,17]),udp.subarray(4,6),udp,payload]))
  udp.writeUInt16BE(sum || 65535,6)
  // Drop MACs, padding and FCS. Preserve time and VLAN tags.
  const out = Buffer.concat([record.subarray(0,8),Buffer.alloc(20),frame.subarray(12,start),ip,udp,payload])
  out.writeUInt32LE(out.length-16,8)
  out.writeUInt32LE(out.length-16,12)
  return out
}
