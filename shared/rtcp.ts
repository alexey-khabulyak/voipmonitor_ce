import { codecName } from './cdr.ts'

export interface RtcpReport {
  time: number
  source: string
  destination: string
  sport: number
  dport: number
  type: 'SR' | 'RR'
  sender: number
  sent: number | null
  block: {
    ssrc: number, fraction: number, lost: number, sequence: number, jitter: number, delay: number | null
  } | null
}
export interface RtcpCapture {
  reports: RtcpReport[]
  skipped: number
  limited: boolean
  partial: boolean
}

interface MediaStream {
  source: string | null, destination: string | null, sport: number | null, dport: number | null
  ssrc: number | null, direction: number | null, payload: number | null
}

// Report blocks describe the remote media SSRC. The RTCP sender's SSRC
// identifies a different stream and must never be used for receiver loss.
export function reportedStream<T extends MediaStream>(report: RtcpReport, streams: T[]) {
  const block = report.block
  if (!block) return
  const candidates = streams.filter(s => s.ssrc === block.ssrc &&
    s.destination === report.source && s.source === report.destination)
  if (candidates.length === 1) return candidates[0]
  // Disambiguate RTP/RTCP mux and separate RTCP port pairs when possible.
  const paired = candidates.filter(s => s.sport != null && s.dport != null &&
    ((s.sport === report.dport && s.dport === report.sport) ||
     (s.sport + 1 === report.dport && s.dport + 1 === report.sport)))
  if (paired.length === 1) return paired[0]
}

// Known RTP clocks only. G.722 uses an 8 kHz RTP clock and Opus always 48 kHz.
export function rtpClock(payload: number | null) {
  const name = codecName(payload)
  if (name === 'Opus' || name === 'X-Opus') return 48000
  if (['PCMU', 'PCMA', 'G.722', 'G.729', 'G.723', 'GSM', 'iLBC', 'AMR'].includes(name)) return 8000
  if (name === 'AMR-WB') return 16000
  return null
}

export function jitterMs(ticks: number, payload: number | null) {
  const clock = rtpClock(payload)
  return clock ? ticks * 1000 / clock : null
}

export function lossPercent(fraction: number) {
  return fraction * 100 / 256
}
