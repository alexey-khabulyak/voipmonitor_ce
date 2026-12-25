import { z } from 'zod'
import { timePeriod } from './timePeriods.ts'

// Activity codes exposed by GUI 2026.9.2.901. Keep unknown codes visible.
export const nativeActivities:Record<number,string>={
  1:'Скачать WAV',
  2:'Скачать PCAP',
  3:'Слушать записи',
  4:'Просмотр факсов',
  5:'Пакетное скачивание',
  6:'Копирование PCAP в Safe Spool',
  7:'Просмотр расшифровки аудио',
  8:'Создание расшифровки аудио',
  11:'Фильтр CDR',
  91:'Вход',
  92:'Выход',
  93:'Запуск Live Sniffer',
  94:'Остановка Live Sniffer',
  95:'API getVoiceRecording',
  96:'API getPCAP',
  97:'API handleActiveCall',
  98:'API getVoipCalls',
  99:'API getShareURL',
  101:'Создание правила захвата',
  102:'Удаление правила захвата',
  103:'Изменение правила захвата',
  104:'API getSipDiagram',
  105:'API getAudioGraph',
  106:'Автоудаление правила захвата',
  107:'Автоотключение правила захвата',
}
// The official audit_log.reason column is utf8mb3 on the reference schema.
export function validNativeReason(value:string) {
  return value.length<=512 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/.test(value)
}
export const nativeAuditSize=30
const instant=z.coerce.number().int().min(0).max(253402300799999)
export const nativeAuditFilters=z.strictObject({
  from:instant.optional(), to:instant.optional(),
  search:z.string().trim().max(128).optional(),
  before:z.coerce.number().int().min(0).max(2147483647).optional(),
  page:z.coerce.number().int().min(1).max(Math.ceil(2147483647/nativeAuditSize)).default(1),
}).refine(value=>value.from===undefined || value.to===undefined || value.from<value.to)
export type NativeAuditFilter=z.infer<typeof nativeAuditFilters>
export type NativeAuditRow={
  id:number, at:number|null, username:string|null, activity:number|null, reason:string|null, linked?:boolean
}
export const nativeAuditCallsQuery=z.strictObject({
  zone:timePeriod.shape.zone.optional(),
  id:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2147483647)),
  page:z.coerce.number().int().min(1).max(Math.ceil(2147483647/nativeAuditSize)).default(1),
})
export type NativeAuditCall={ID:string,calldate:string,caller:string|null,called:string|null}
export type NativeAuditCriterion={
  field:'from'|'to'|'caller'|'called'|'number'|'sourceIp'|'destinationIp'|'ip'|'sourcePort'|'destinationPort'|'port'|'sipCode'
    |'callerDomain'|'calledDomain'|'domain'|'duration'|'connectDuration'|'pdd'|'ringing'|'sensor'|'hangup',
  // atLeast and below are the stock "gt" and "lt" fields: GUI 2026.9.2 compares them as >= and <.
  match:'exact'|'prefix'|'suffix'|'contains'|'atLeast'|'below',
  value:string
}
export type NativeAuditCalls={
  rows:NativeAuditCall[], more:boolean,
  criteria?:NativeAuditCriterion[], unavailable?:'author'|'filter'
}
export type NativeAuditPage={rows:NativeAuditRow[],page:number,total:number,before:number}
