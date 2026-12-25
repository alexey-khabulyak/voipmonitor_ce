import type { CaptureSource } from './sipFlow.ts'

// VoIPmonitor synthesizes a blank Ethernet header and an IPv4 header with TTL 50
// for HEP. This is a frame signature, not the capture ID from the HEP envelope.
function captureSource(frame: Buffer, ip: number): CaptureSource {
  const dstBlank = frame.subarray(0, 6).every(byte => byte === 0)
  const srcBlank = frame.subarray(6, 12).every(byte => byte === 0)
  if (!srcBlank && !dstBlank) return 'local'
  if (srcBlank && dstBlank && ip === 14 && frame[ip] === 0x45 && frame[ip + 1] === 0 &&
      frame.readUInt32BE(ip + 4) === 0 && frame[ip + 8] === 50 && frame.readUInt16BE(ip + 10) === 0)
    return 'hep'
  return 'unknown'
}

export function frameData(frame: Buffer, strict = false) {
  let ip = 14
  if (frame.length < ip) return
  while ([0x8100, 0x88a8].includes(frame.readUInt16BE(ip - 2))) {
    ip += 4
    if (frame.length < ip) return
  }
  if (frame.readUInt16BE(ip - 2) !== 0x0800 || frame.length < ip + 20 || frame[ip]! >> 4 !== 4) return
  if (frame.readUInt16BE(ip + 6) & 0x3fff) return // fragmented IPv4
  const start = ip + (frame[ip]! & 15) * 4
  const end = ip + frame.readUInt16BE(ip + 2)
  const max = Math.min(end, frame.length)
  if (start < ip + 20 || start + 8 > max) return
  const transport = frame[ip + 9] === 17 ? 'UDP' : frame[ip + 9] === 6 ? 'TCP' : null
  if (!transport || (transport === 'TCP' && start + 20 > max)) return
  const head = transport === 'UDP' ? 8 : (frame[start + 12]! >> 4) * 4
  const stop = transport === 'UDP' ? start + frame.readUInt16BE(start + 4) : end
  if ((transport === 'TCP' && head < 20) || stop < start + head || stop > end) return
  if (strict && (stop !== end || end !== frame.length)) return
  const address = (pos: number, port: number) => frame.subarray(ip + pos, ip + pos + 4).join('.') + ':' + frame.readUInt16BE(start + port)
  const sequence=transport==='TCP' ? (frame.readUInt32BE(start+4)+((frame[start+13]!&2)?1:0))>>>0 : undefined
  const flags=transport==='TCP'?frame[start+13]!:0
  return { transport, sequence, flags, captureSource: captureSource(frame, ip), from: address(12, 0), to: address(16, 2),
    bytes: frame.subarray(start + head, Math.min(stop, max)), truncated: stop > max } as const
}
