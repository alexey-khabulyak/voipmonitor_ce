import type { CodebookKind } from './nativeCodebooks.ts'
import type { NativeCdrPeriod } from './nativeCdrPeriod.ts'
import { z } from 'zod'
import { hasRestrictions, strictestMask, type NumberMask, type Visibility } from './visibility.ts'

export const permissionSections = {
  CDR: {
    calls: 'Звонки (CDR)', details: 'Детали звонка', sip: 'Обмен SIP', dtmf: 'Нажатия DTMF', dtmfDigits: 'Цифры DTMF',
    writeNotes: 'Изменение заметок CDR', play: 'Слушать записи', spectrogram: 'Спектрограмма через API без прослушивания', wav: 'Скачать WAV', pcap: 'Скачать PCAP', export: 'Экспорт CDR', share: 'Обмен CDR по ссылке',
  },
  'Мониторинг': {
    ss7:'SS7 / ISUP', registrations: 'SIP-регистрации', live: 'Активные звонки', listen: 'Слушать вживую',
    sniffer: 'Захват SIP', messages: 'Сообщения SIP',
  },
  'Аналитика': {
    summary: 'Сводка CDR', charts: 'Графики и RTP', dashboard: 'Панель мониторинга',
    network: 'Карта сети', reports: 'Отчёты и расписание', alerts: 'Оповещения', tickets: 'Обращения',
  },
  'Настройки': {
    system: 'Системные настройки', aliases: 'Управление алиасами IP', sensors: 'Управление сенсорами', capture: 'Правила захвата',
    headerPublish: 'Публикация заголовков CDR',
    directories: 'Чтение справочников', directoryEdit: 'Изменение справочников',
    users: 'Управление пользователями', groups: 'Управление группами',
    audit: 'Просмотр аудита', webApi: 'Внешний API', billing: 'Биллинг', deleteCdr: 'Удаление записей CDR', purgeAlerts: 'Очистка журнала оповещений',
  },
}
export const permissions = { ...permissionSections.CDR, ...permissionSections['Мониторинг'],
  ...permissionSections['Аналитика'], ...permissionSections['Настройки'] }
export type Permission = keyof typeof permissions
export const flags = Object.keys(permissions) as Permission[]
export const nativeUsername = z.string().min(1).max(256).refine(v=>v===v.trim() && !/[\p{Cc}\p{Cs}]/u.test(v))
export const passphrase = z.string().min(12).max(128).refine(v => !!v.trim())
export const accountEmail = z.email().max(254).nullable()
export type JournalAccess = 'all' | 'messages' | 'transactions' | 'none'
export type NativeActions = { changePassword?:true, otpSetup?:'new'|'change', billingApply?:true, billingPrices?:true, privateShare?:true, temporaryShares?:true, alertEdit?:true, alertSent?:true, privateAlerts?:true, captureMask?:number, captureReadOnly?:true, captureReload?:true, liveMap?:true, codebooks?:CodebookKind[], codebookEdit?:true, cdrDirection?:true, manualReport?:true, reportDefinitions?:true, reportRename?:true, reportPeriod?:true, reportParameters?:import('./nativeReportParameters.ts').ParameterPolicy, reportMetrics?:import('./nativeReportPreview.ts').ExtraMetric[], reportExecution?:{chartPdf?:boolean,emailGroups:boolean,diagnostics:boolean,plots:boolean,trends:boolean,comparison:boolean,proxy:boolean,rtp:boolean,rtpSides?:boolean,links:boolean,traffic:boolean,alerts:boolean}, reportArchive?:true, reportSend?:true, reportToggle?:true, reportPreview?:import('./nativeReportPreview.ts').PreviewGroup[], reportOutput?:import('./nativeReportOutput.ts').OutputPolicy, reportSchedule?:import('./nativeReportSchedule.ts').SchedulePermissions, reportSettings?:{admin:boolean, transfer:boolean, privacy:boolean}, reportSharing?:'admin'|'group', reportCreate?:{privateOnly:boolean, admin:boolean}, sentReports?:true, simpleCdr?:true, noRtp?:true, hideCdrGroups?:true, connectedOnly?:true, auditMode:0|1|2, fax:boolean, uploadPcap:boolean, journals:JournalAccess, messageFile:boolean }
export type Identity = { cdrPeriod?:NativeCdrPeriod, nativeActions?: NativeActions, cdrDeleteEnabled?: boolean, provider: 'voipmonitor', id: string, name: string, grants: Permission[], pending: boolean, restricted?: boolean, numberMask?: NumberMask }

// Only modules with row-level filtering can be delegated to restricted accounts.
export const scopedPermissions: Permission[] = [
  'directories',
  'calls','details','sip','dtmf','dtmfDigits','writeNotes','play','wav','pcap','export','registrations','live','listen','sniffer','messages','tickets','alerts','audit','summary','charts','dashboard','network','reports',
]

export const maskedPermissions: Permission[] = [
  'calls','details','export','registrations','live','sniffer','messages','tickets','alerts','audit','summary','charts','dashboard','network','reports',
]

export function availableRights(...rules: (Visibility | undefined)[]) {
  let rights = strictestMask(...rules) ? maskedPermissions : rules.some(hasRestrictions) ? scopedPermissions : flags
  // Live Calls rechecks Manager columns for each call. Raw SIP capture cannot
  // reuse the CDR header, domain or VLAN fields of that snapshot.
  if (rules.some(rule=>rule?.vlans?.length || rule?.domains?.trim() || rule?.cdrHeaders?.length || rule?.messageHeaders?.length))
    rights=rights.filter(key=>key!=='sniffer')
  return rights
}

export const pages = ['calls','summary','charts','dashboard','network','reports','alerts','live',
  'sniffer','messages','tickets','registrations','aliases','directories','sensors','system','capture','audit'] as const
export function canViewLiveMap(identity:Identity|null|undefined) {
  return identity?.nativeActions?.liveMap===true
}
export function canViewFax(identity:Identity) {
  return !identity.numberMask && identity.nativeActions?.fax===true
}
export function journalAccess(identity:Identity):JournalAccess {
  if(!identity.grants.includes('messages')) return 'none'
  return identity.nativeActions?.journals??'none'
}
export function canReadMessageFile(identity:Identity,method:string) {
  const access=journalAccess(identity)
  if(identity.numberMask || access==='none') return false
  if(method==='MESSAGE') return access!=='transactions' &&
    identity.nativeActions?.messageFile===true
  return access!=='messages'
}
export function canVisit(identity: Identity, path: string) {
  if (path === '' || path === '/') path = '/calls'
  if (path === '/live' && canViewLiveMap(identity)) return true
  if (path === '/access') return true
  if (path === '/directories')
    return !identity.restricted && !identity.numberMask && !!identity.nativeActions?.codebooks?.length
  if (path === '/alerts')
    return !identity.numberMask && !identity.restricted && !!(identity.nativeActions?.alertEdit || identity.nativeActions?.alertSent)
  if (path === '/reports') return identity.nativeActions?.manualReport===true ||
    (!identity.numberMask && !!(identity.nativeActions?.reportDefinitions || identity.nativeActions?.sentReports))
  if (path === '/scheduler' || path === '/storage') return !identity.restricted && !identity.numberMask &&
    identity.grants.includes('users') && identity.grants.includes('groups')
  if (path === '/system') return false
  if (path === '/ss7') return !identity.restricted && !identity.numberMask && identity.grants.includes('ss7')
  if (path === '/billing') return !identity.restricted && !identity.numberMask && identity.grants.includes('billing') && identity.grants.includes('calls')
  if (path === '/concurrent') return identity.grants.includes('charts')
  if (path === '/diagnostics') return !identity.restricted && !identity.numberMask && identity.grants.includes('sensors')
  if (path === '/pcap-import') return !identity.restricted && !identity.numberMask &&
    identity.nativeActions?.uploadPcap===true
  if (path === '/cdr-headers') return !identity.restricted && !identity.numberMask &&
    identity.grants.includes('calls') && identity.grants.includes('details') && identity.grants.includes('directories')
  if (path === '/prefixes' || path === '/geoip') return identity.grants.includes('directories') && !identity.restricted && !identity.numberMask
  if (path === '/tickets' && !identity.grants.includes('calls')) return false
  return pages.some(key => path === '/' + key && identity.grants.includes(key))
}
