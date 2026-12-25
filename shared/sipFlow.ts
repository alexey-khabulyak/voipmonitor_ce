export const captureLabels = { local: 'Интерфейс', hep: 'HEP', unknown: 'Неизвестно' } as const
export type CaptureSource = keyof typeof captureLabels
export type CaptureFilter = CaptureSource | 'all'

export function filterCapture<T extends Pick<SipMessage,'captureSource'>>(rows: T[], source: CaptureFilter) {
  return source === 'all' ? rows : rows.filter(row => (row.captureSource ?? 'unknown') === source)
}

export interface SipMessage {
  frameNumber?: number // One-based frame index in the source PCAP
  wireLength?: number // PCAP original length, including link-layer headers
  captureSource?: CaptureSource
  leg?: string
  time: number // Unix microseconds, capture precision
  from: string
  to: string
  transport: 'UDP' | 'TCP'
  method: string
  code: number | null
  label: string
  cseq: string | null
  repeated: boolean
  truncated: boolean
  headers: string
  body: string
  sdp: boolean
}

export type SipGroups = Record<string,{id:string, name:string}>

export interface SipFlow {
  ipGroups?: SipGroups
  hostLabels?: Record<string,import('./ipAliases.ts').HostLabel>
  messages: SipMessage[]
  skipped: number
  partial: boolean
  limited: boolean
}

// Group columns affect the diagram only. Keep both endpoints visible when
// the packet itself travels between two members of the same group.
export function sipColumns(messages: Pick<SipMessage,'from'|'to'>[], groups?: SipGroups) {
  const columns = new Map<string,{key:string, address:string, group?:string}>()
  function column(address:string, group?:SipGroups[string]) {
    const key = group?.id ?? address
    if (!columns.has(key)) columns.set(key,{key,address,group:group?.name})
    return key
  }
  const pairs = messages.map(({from,to}) => {
    const a=groups?.[from], b=groups?.[to]
    const separate=a && a.id===b?.id
    return {start:column(from,separate ? undefined : a),end:column(to,separate ? undefined : b)}
  })
  return {nodes:[...columns.values()],pairs}
}

export function combineFlows(flows: { leg: string, flow: SipFlow }[]): SipFlow {
  const messages = flows.flatMap(({ leg, flow }) => flow.messages.map(m => ({ ...m, leg })))
  messages.sort((a, b) => a.time - b.time)
  return {
    messages,
    skipped: flows.reduce((count, item) => count + item.flow.skipped, 0),
    partial: flows.some(item => item.flow.partial),
    limited: flows.some(item => item.flow.limited),
  }
}
