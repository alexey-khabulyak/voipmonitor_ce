import type { GeoPlace } from './callMap.ts'

export type LiveCall = {
  id: string, sensorId: number, sensor: string, started: number, seconds: number,
  caller: string, called: string, source: string, destination: string,
  code: number | null, connected: boolean
  callId: string, proxies: string[]
  sourcePlace?: GeoPlace, destinationPlace?: GeoPlace
}
export type LiveStatus = { sensors: { id:number, name:string }[], available: number, failed: string[], limited: string[], database?: string }
export type LiveMapPair = { sensor:number, from:GeoPlace|null, to:GeoPlace|null, count:number }
export type LiveMapUpdate = { channel:'calls.map', status:LiveStatus, pairs:LiveMapPair[] }
export type LiveUpdate = {
  channel: 'calls.active', type: 'snapshot' | 'delta', rows: LiveCall[], removed: string[], status: LiveStatus
}
export type LivePacket = {
  time:number, from:string, to:string, code:number | null, method:string, cseq:number | null, bytes:number
}
export type LiveCdr = {
  ID:string, calldate:string, caller:string | null, called:string | null, duration:number | null,
  lastSIPresponseNum:number | null
}
export type LiveCodec = 'PCMA' | 'PCMU' | 'no-rtp' | 'unsupported' | 'ended'
export type AudioStop = 'unavailable' | 'ended' | 'disabled' | 'silent' | 'busy' | 'stopped' | 'unsupported'
export type AudioFrame = { channel:'calls.audio', token:string } & ({ pcm:string } | { stop:AudioStop })
export type DetailChannel = `calls.info:${string}`
export type LiveDetail = {
  channel:DetailChannel
  state:'active' | 'disabled' | 'unavailable' | 'unknown' | 'ended' | 'waiting' | 'found' | 'timeout' | 'database' | 'no-id'
  audio?:LiveCodec
  packets?:LivePacket[], omitted?:number, candidates?:LiveCdr[], more?:boolean
}
export type JournalUpdate = { channel:'registrations.active' | 'cdr.history', available:boolean, revision?:string }
export type SessionUpdate = { channel: 'auth.session', id: string, idleMs?:number }
export type LiveFrame = LiveMapUpdate | LiveUpdate | LiveDetail | JournalUpdate | import('./messages.ts').HistoryUpdate | import('./sensor-status.ts').SensorUpdate | SessionUpdate

export function liveState(row: LiveCall) {
  if (row.connected) return 'В разговоре'
  if (row.code === 401 || row.code === 407) return 'Аутентификация'
  if (row.code === 180) return 'Вызов'
  if (row.code === 183) return 'Ход вызова'
  if (row.code && row.code >= 400) return 'Ошибка'
  if (row.code && row.code >= 300) return 'Перенаправление'
  return 'Установка соединения'
}
