export const messageMethods = ['MESSAGE','OPTIONS','SUBSCRIBE','NOTIFY'] as const
export type MessageMethod = typeof messageMethods[number]
export const messageTypes = { OPTIONS:8, SUBSCRIBE:7, NOTIFY:9 } as const
export interface MessageRow {
  id:string
  time:string
  method:MessageMethod
  sensorId:number|null
  source:string|null
  destination:string|null
  sport:number|null
  dport:number|null
  caller:string|null
  called:string|null
  callerDomain:string|null
  calledDomain:string|null
  reference:string|null
  cseq:number|null
  code:number|null
  latency:number|null
  repeats:number|null
  bytes:number|null
  capture:boolean
}
export type MessagePage = {
  rows:MessageRow[], sensors:{id:number,name:string}[], total:number, size:number, updated:number, revision?:string
}
export type HistoryUpdate = { channel:'messages.history', available:boolean, revision?:string }

export function needsHistoryRefresh(signal:HistoryUpdate, page:MessagePage|undefined, failed:boolean) {
  return signal.available && (failed || !signal.revision || !page || signal.revision !== page.revision)
}
