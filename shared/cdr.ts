import { codecFamilies } from './rtp.ts'

export const callDirections = ['inbound','outbound','internal','unknown'] as const
export type CallDirection = typeof callDirections[number]
export const directionLabels = {
  inbound:'Входящий', outbound:'Исходящий', internal:'Внутренний', unknown:'Не определено',
} satisfies Record<CallDirection,string>

export const cdrFields = [
  'ID', 'calldate', 'caller', 'source', 'called', 'destination', 'direction', 'lastSIPresponseNum',
  'duration', 'connect_duration', 'mos', 'id_sensor', 'callend', 'progress_time',
  'payload', 'uaA', 'uaB', 'sipText', 'whohanged', 'price',
] as const

export type CdrField = typeof cdrFields[number]
export const simpleCdrFields: readonly CdrField[] = ['ID','calldate','duration','caller','called','lastSIPresponseNum']

export const pageSizes = [1, 10, 25, 50, 100] as const
// Upper bound for one CSV export of checked rows. Larger sets are exported by filter.
export const maxSelectedCalls = 5000

export const specs: Record<CdrField, [string, string, number, boolean?]> = {
  ID: ['ID', 'id', 82],
  calldate: ['Начало', 'start', 154],
  caller: ['Откуда', 'from', 132],
  source: ['IP источника', 'ip', 128],
  called: ['Куда', 'to', 132],
  destination: ['IP назначения', 'ip', 128],
  lastSIPresponseNum: ['SIP', 'response', 62],
  duration: ['Длительность', 'elapsed', 112],
  connect_duration: ['Разговор', 'talk', 94],
  mos: ['MOS A / B', 'mos', 98],
  id_sensor: ['Сенсор', 'sensor', 84, true],
  callend: ['Конец', 'end', 154, true],
  progress_time: ['PDD, с', 'pdd', 78, true],
  payload: ['Кодек', 'codec', 112, true],
  uaA: ['User-Agent A', 'ua', 210, true],
  uaB: ['User-Agent B', 'ua', 210, true],
  sipText: ['Текст SIP', 'sip-text', 160, true],
  price: ['Стоимость', 'price', 235, true],
  direction: ['Направление', 'call-direction', 122, true],
  whohanged: ['Отбой', 'hangup', 104, true],
}

const codecs = new Map(Object.entries(codecFamilies).flatMap(([name, ids]) => ids.map(id => [id, name] as const)))

// The sensor writes 0 or 255 when it has no MOS estimate for a side.
export function mosScore(value: number | null | undefined) {
  return value == null || value === 0 || value === 255 ? null : value
}

export function codecName(id: number | null) {
  if (id == null || id < 0) return '—'
  return codecs.get(id) ?? `ID ${id}`
}
