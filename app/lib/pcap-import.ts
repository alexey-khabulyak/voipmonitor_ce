export const maxBytes = 32 * 1024 * 1024
const maxRecords = 100_000

export class CaptureError extends Error {}
export type LocalPacket = {
  id: number, ms: number, fraction: string, captured: number, wire: number,
  source: string, destination: string, protocol: string, description: string,
  transport?: string, code?: number, callId?: string, headers?: string,
}

const decoder = new TextDecoder()
const sipLine = /^(?:SIP\/2\.0 ([1-6]\d\d)(?: .*)?|[A-Z][A-Z0-9.-]{0,31} [^ ]+ SIP\/2\.0)$/
const visibleHeader = /^(Via|v|From|f|To|t|Call-ID|i|CSeq|Contact|m|Max-Forwards|Route|Record-Route|User-Agent|Server|Content-Type|c|Content-Length|l|Reason|X-Correlation-ID)[ \t]*:(.*)$/i

function sip(packet: LocalPacket, data: Uint8Array) {
  // Keep only selected, complete header lines. Never include a body or folded continuation.
  const lines = decoder.decode(data.subarray(0, 16384)).split(/\r?\n/)
  lines.pop()
  const first = lines.shift()
  if (!first || first.length > 1024) return
  const match = sipLine.exec(first)
  if (!match) return
  packet.protocol = 'SIP'
  packet.description = first
  if (match[1]) packet.code = Number(match[1])
  const headers = [first]
  for (const line of lines) {
    if (!line.trim()) break
    const parts = visibleHeader.exec(line)
    if (!parts) continue
    if (/^(call-id|i)$/i.test(parts[1]!)) packet.callId = parts[2]!.trim().slice(0, 512)
    headers.push(line)
  }
  packet.headers = headers.join('\n')
}

function decodePayload(packet: LocalPacket, view: DataView, start: number, end: number) {
  const size = end - start
  if (size < 4) return
  const first = view.getUint8(start)
  if (first >= 65 && first <= 90) {
    sip(packet, new Uint8Array(view.buffer, start, size))
    return
  }
  if (packet.transport !== 'UDP' || first >> 6 !== 2) return
  // RTP/RTCP detection is heuristic without the SDP negotiation.
  const type = view.getUint8(start + 1)
  if (type >= 192 && type <= 223) {
    if (size >= 8 && (view.getUint16(start + 2) + 1) * 4 <= size) {
      packet.protocol = 'RTCP'
      packet.description = 'PT ' + type
    }
    return
  }
  let headerSize = 12 + 4 * (first & 15)
  if (first & 16) {
    if (headerSize + 4 > size) return
    headerSize += 4 + view.getUint16(start + headerSize + 2) * 4
  }
  if (size < headerSize) return
  packet.protocol = 'RTP'
  packet.description = 'PT ' + (type & 127) + ' · Seq ' + view.getUint16(start + 2)
    + ' · SSRC 0x' + view.getUint32(start + 8).toString(16).padStart(8, '0')
}

function address(view: DataView, pos: number, v6: boolean) {
  if (v6) return '[' + Array.from({ length: 8 }, (_, i) => view.getUint16(pos + i * 2).toString(16)).join(':') + ']'
  return new Uint8Array(view.buffer, pos, 4).join('.')
}

function decodeFrame(packet: LocalPacket, view: DataView, link: number, start: number) {
  let end = start + packet.captured
  const offset = link === 1 ? 14 : link === 113 ? 16 : link === 276 ? 20 : 0
  let pos = start + offset
  if (pos >= end) return
  let kind = offset ? view.getUint16(link === 276 ? start : pos - 2)
    : (view.getUint8(pos) >> 4) === 6 ? 0x86dd : 0x0800
  while (kind === 0x8100 || kind === 0x88a8) {
    if (pos + 4 > end) return
    kind = view.getUint16(pos + 2)
    pos += 4
  }
  const v6 = kind === 0x86dd
  if (!v6 && kind !== 0x0800) {
    packet.protocol = kind === 0x0806 ? 'ARP' : 'L2'
    packet.description = '0x' + kind.toString(16)
    return
  }
  packet.protocol = v6 ? 'IPv6' : 'IPv4'
  if (pos + (v6 ? 40 : 20) > end || view.getUint8(pos) >> 4 !== (v6 ? 6 : 4)) return
  const header = v6 ? 40 : (view.getUint8(pos) & 15) * 4
  end = Math.min(end, pos + (v6 ? 40 + view.getUint16(pos + 4) : view.getUint16(pos + 2)))
  if (header < 20 || pos + header > end) return
  packet.source = address(view, pos + (v6 ? 8 : 12), v6)
  packet.destination = address(view, pos + (v6 ? 24 : 16), v6)
  const proto = view.getUint8(pos + (v6 ? 6 : 9))
  if (!v6 && (view.getUint16(pos + 6) & 0x3fff)) return
  pos += header
  if (proto !== 6 && proto !== 17) {
    packet.description = 'IP #' + proto
    return
  }
  packet.protocol = packet.transport = proto === 6 ? 'TCP' : 'UDP'
  if (pos + (proto === 6 ? 20 : 8) > end) return
  packet.source += ':' + view.getUint16(pos)
  packet.destination += ':' + view.getUint16(pos + 2)
  const length = proto === 6 ? (view.getUint8(pos + 12) >> 4) * 4 : 8
  if (proto === 6 && length < 20) return
  if (proto === 17) end = Math.min(end, pos + view.getUint16(pos + 4))
  decodePayload(packet, view, pos + length, end)
}

// Keep file order even if the capture contains out-of-order timestamps.
export async function readPcap(file: Blob, signal?: AbortSignal) {
  if (!file.size) throw new CaptureError('В файле нет пакетов.')
  if (file.size > maxBytes) throw new CaptureError('Размер файла превышает 32 МиБ.')
  const invalid = () => new CaptureError('Файл PCAP повреждён или записан не полностью.')
  const unsupported = () => new CaptureError('Формат не поддерживается. Выберите классический PCAP 2.4 без сжатия.')
  const view = new DataView(await file.arrayBuffer())
  signal?.throwIfAborted()
  if (file.size < 4) throw invalid()
  const magic = view.getUint32(0)
  const le = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1
  const nano = magic === 0xa1b23c4d || magic === 0x4d3cb2a1
  if (!le && !nano && magic !== 0xa1b2c3d4) throw unsupported()
  if (file.size < 24) throw invalid()
  if (view.getUint16(4, le) !== 2 || view.getUint16(6, le) !== 4) throw unsupported()
  const snap = view.getUint32(16, le)
  const link = view.getUint32(20, le) & 0xffff
  if (!snap) throw invalid()
  if (![1, 101, 113, 276, 228, 229].includes(link)) throw new CaptureError('Тип канального уровня PCAP не поддерживается.')
  const packets: LocalPacket[] = []
  for (let pos = 24; pos < file.size;) {
    if (packets.length >= maxRecords) throw new CaptureError('В файле больше 100 000 пакетов.')
    if (pos + 16 > file.size) throw invalid()
    const ms = view.getUint32(pos, le) * 1000
    const fraction = view.getUint32(pos + 4, le).toString().padStart(nano ? 9 : 6, '0')
    const captured = view.getUint32(pos + 8, le)
    const wire = view.getUint32(pos + 12, le)
    pos += 16
    if (fraction.length > (nano ? 9 : 6) || captured > snap || captured > wire || pos + captured > file.size) throw invalid()
    const packet: LocalPacket = { id: packets.length + 1, ms, fraction, captured, wire,
      source: '', destination: '', protocol: 'L2', description: '' }
    decodeFrame(packet, view, link, pos)
    packets.push(packet)
    pos += captured
    if (packets.length % 1000 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
    }
  }
  if (!packets.length) throw new CaptureError('В файле нет пакетов.')
  return packets
}
