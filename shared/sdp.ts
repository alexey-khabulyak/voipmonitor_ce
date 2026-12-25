import type { SipMessage } from './sipFlow.ts'
import { codecName } from './cdr.ts'

// RTP/AVP static audio payloads. Dynamic PTs are local to the SDP media section,
// unrelated to the codec IDs in cdr_rtp.payload.
const audio: Record<string, string> = {
  0: 'PCMU/8000', 3: 'GSM/8000', 4: 'G723/8000', 5: 'DVI4/8000', 6: 'DVI4/16000',
  7: 'LPC/8000', 8: 'PCMA/8000', 9: 'G722/8000', 10: 'L16/44100/2', 11: 'L16/44100',
  12: 'QCELP/8000', 13: 'CN/8000', 14: 'MPA/90000', 15: 'G728/8000', 16: 'DVI4/11025',
  17: 'DVI4/22050', 18: 'G729/8000',
}
const normalize = (s: string) => s.toLowerCase().replaceAll('.', '')
// SDP names G.726 by bit rate, e.g. G726-32 or AAL2-G726-32. The sensor reports only the family.
const family = (s: string) => normalize(s).replace(/^((?:aal2-)?g726)-(?:16|24|32|40)$/, '$1')
function formatKey(format: string) {
  const [name, rate, channels] = format.split('/')
  return [normalize(name!), rate, channels ?? '1'].join('/')
}

export interface Media {
  index: number
  type: string
  protocol: string
  address: string
  port: number | null
  mode: string
  ptime: string
  formats: { pt: string, value: string }[]
}

export function parseSdp(body: string) {
  const sections: Media[] = []
  const session = { address: '', mode: 'sendrecv', ptime: '' }
  let media: Media | undefined
  let mappings = new Map<string, string>()
  function finish() {
    if (!media) return
    for (const f of media.formats) {
      f.value = media.type === 'image' && /^udptl$/i.test(media.protocol) && /^t38$/i.test(f.pt) ? 'T.38'
        : mappings.get(f.pt) ?? (media.type === 'audio' && Object.hasOwn(audio, f.pt) ? audio[f.pt]! : '')
    }
  }
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('m=')) {
      finish()
      const [type, port, protocol, ...pts] = line.slice(2).trim().split(/\s+/)
      const n = Number(port?.split('/')[0])
      media = { ...session, index: sections.length, type: type ?? '', protocol: protocol ?? '',
        port: /^\d+(\/\d+)?$/.test(port ?? '') && n <= 65535 ? n : null,
        formats: pts.map(pt => ({ pt, value: '' })) }
      sections.push(media)
      mappings = new Map()
      continue
    }
    const target = media ?? session
    const address = /^c=IN\s+IP[46]\s+([^/\s]+)/i.exec(line)
    const mode = /^a=(sendrecv|recvonly|sendonly|inactive)\s*$/i.exec(line)
    const interval = /^a=ptime:\s*(\d+(?:\.\d+)?)\s*$/i.exec(line)
    const map = /^a=rtpmap:\s*(\d+)\s+([^\s/]+\/\d+(?:\/\d+)?)/i.exec(line)
    if (address) target.address = address[1]!
    if (mode) target.mode = mode[1]!.toLowerCase()
    if (interval) target.ptime = interval[1]!
    if (map && media) mappings.set(map[1]!, map[2]!)
  }
  finish()
  return sections
}

export function commonFormats(offer: Media, answer: Media) {
  if (offer.type !== answer.type || offer.protocol !== answer.protocol || !offer.port || !answer.port) return []
  const offered = new Set(offer.formats.map(f => formatKey(f.value)))
  return answer.formats.filter(f => f.value && offered.has(formatKey(f.value))).map(f => f.value)
}

type Party = 'A' | 'B'
export interface Description {
  packet: number
  message: SipMessage
  side?: Party
  media: Media[]
}
export interface Exchange {
  method: string
  cseq: string | null
  offer?: Description
  answer?: Description
  code: number | null
  dialog: string
  reinvite: boolean
}

const opposite = (side?: Party) => side === 'A' ? 'B' : side === 'B' ? 'A' : undefined
function tags(headers: string) {
  const tag = (line?: string) => /;\s*tag=([^;\s]+)/i.exec(line ?? '')?.[1] ?? ''
  return {
    id: /^(?:Call-ID|i):\s*(\S+)/im.exec(headers)?.[1] ?? '',
    from: tag(/^(?:From|f):.*$/im.exec(headers)?.[0]),
    to: tag(/^(?:To|t):.*$/im.exec(headers)?.[0]),
    branch: /^(?:Via|v):.*?;\s*branch=([^;\s,]+)/im.exec(headers)?.[1] ?? '',
  }
}

// Keep each provisional and final SDP in capture order. A response to an
// offerless INVITE can itself be the offer, completed by ACK or PRACK.
export function exchanges(messages: SipMessage[]) {
  const history: Exchange[] = []
  const callers = new Map<string, { tag: string, endpoint: string }>()
  const requests = new Map<string, { side?: Party, row: Exchange, answered: boolean, delayed: boolean }>()
  const late = new Map<string, Exchange>()
  messages.forEach((m, packet) => {
    if (m.repeated || !['INVITE','ACK','UPDATE','PRACK'].includes(m.method)) return
    const { id, from, to, branch } = tags(m.headers)
    const response = m.code != null
    const src = response ? m.to : m.from
    const dst = response ? m.from : m.to
    const dialog = JSON.stringify([id, ...[from, to].sort()])
    const transaction = JSON.stringify([id, m.method, m.cseq, src, dst, branch])
    if (!response && m.method === 'INVITE' && !to && !callers.has(id))
      callers.set(id, { tag: from, endpoint: src })
    const caller = callers.get(id)
    const side: Party | undefined = caller?.tag && from === caller.tag ? 'A'
      : caller?.tag && to === caller.tag ? 'B'
      : caller?.endpoint === src ? 'A' : caller?.endpoint === dst ? 'B' : undefined
    const describe = (party?: Party): Description => ({ message: m, packet, side: party, media: parseSdp(m.body) })
    const row: Exchange = { method: m.method, cseq: m.cseq, dialog, code: m.code, reinvite: m.method === 'INVITE' && !!to }
    if (!response) {
      if (m.sdp && (m.method === 'ACK' || m.method === 'PRACK')) {
        const seq = m.method === 'ACK' ? m.cseq : /^RAck:\s*\d+\s+(\d+)\s+INVITE/im.exec(m.headers)?.[1]
        const pending = late.get(JSON.stringify([dialog, seq]))
        if (pending && seq) {
          pending.answer = describe(side)
          late.delete(JSON.stringify([dialog, seq]))
          return
        }
      }
      if (m.sdp) {
        if (m.method === 'ACK') row.answer = describe(side)
        else row.offer = describe(side)
        history.push(row)
      }
      if (m.cseq && m.method !== 'ACK') requests.set(transaction, { side, row, answered: false, delayed: !m.sdp && !m.truncated })
      return
    }
    const request = m.cseq ? requests.get(transaction) : undefined
    if (!m.sdp || m.code! >= 300) {
      if (request?.row.offer && m.code! >= 300 && !request.answered) request.row.code = m.code
      return
    }
    if (request) row.reinvite = request.row.reinvite
    if (request?.row.offer) {
      row.offer = request.row.offer
      row.answer = describe(opposite(request.side))
      if (request.answered) history.push(row)
      else Object.assign(request.row, row)
      request.answered = true
    } else if (request?.delayed && m.method === 'INVITE') {
      row.offer = describe(opposite(request.side))
      late.set(JSON.stringify([dialog, m.cseq]), row)
      history.push(row)
    } else {
      row.answer = describe(opposite(side))
      history.push(row)
    }
  })
  return history.sort((a, b) => (a.answer ?? a.offer)!.packet - (b.answer ?? b.offer)!.packet)
}

export type Stream = {
  direction: number | null, destination: string | null, dport: number | null, payload: number | null
}

export function receiving(media: Media, peer: Media) {
  return !!media.port && !!peer.port && media.type === peer.type && media.protocol === peer.protocol
    && media.mode !== 'sendonly' && media.mode !== 'inactive' && peer.mode !== 'recvonly' && peer.mode !== 'inactive'
    && !['0.0.0.0', '::'].includes(media.address)
}

export function compareStream(row: Exchange, index: number, stream: Stream) {
  const receiver = stream.direction === 4 ? 'B' : stream.direction === 8 ? 'A' : undefined
  if (!receiver || !row.offer || !row.answer || row.offer.message.truncated || row.answer.message.truncated) return
  const offer = row.offer.media[index], answer = row.answer.media[index]
  if (!offer || !answer || offer.type !== 'audio' || !offer.protocol.includes('RTP')) return
  const description = row.offer.side === receiver ? row.offer : row.answer.side === receiver ? row.answer : undefined
  const target = description?.media[index]
  if (!description || !target || !receiving(target, target === offer ? answer : offer)) return
  // A second audio m-line may have its own valid destination.
  if (description.media.some(m => m.index !== index && m.type === 'audio' && m.address === stream.destination &&
      m.port === stream.dport && (target.address !== m.address || target.port !== m.port))) return
  const formats = commonFormats(offer, answer)
  const codec = codecName(stream.payload)
  const known = answer.formats.length && offer.formats.length && !codec.startsWith('ID ') && codec !== '—'
    && answer.formats.every(f => f.value) && offer.formats.every(f => f.value)
  return {
    address: target.address && stream.destination ? target.address === stream.destination : undefined,
    port: stream.dport == null ? undefined : target.port === stream.dport,
    codec: formats.some(value => family(value.split('/')[0]!) === family(codec)) ? true : known ? false : undefined,
  }
}
