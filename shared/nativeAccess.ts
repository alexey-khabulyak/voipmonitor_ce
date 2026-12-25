import { z } from 'zod'
import { headerChanges, type HeaderCatalog, type HeaderRow, type HeaderSource } from './nativeHeaderRules.ts'
import { nativeLoginIps, scopeList, stockEntries, stockListText, validVlanId, nativeVisibilitySchema } from './visibility.ts'
import { accountEmail, passphrase, nativeUsername } from './access.ts'

export const nativeGrantNames = {
  can_cdr: 'Звонки (CDR)', can_write_cdr_note: 'Изменение заметок CDR',
  can_play_audio: 'Слушать записи', can_download_audio: 'Скачать WAV',
  can_pcap: 'Скачать PCAP', can_show_fax: 'Просмотр факсов', can_upload_pcap: 'Загрузка PCAP',
  can_register: 'SIP-регистрации', can_activecalls: 'Активные звонки',
  can_listen_active_call: 'Слушать вживую', can_graphs: 'Графики и RTP',
  can_see_spectrogram: 'Просмотр спектрограммы',
  can_transcribe_audio: 'Расшифровка аудио',
  can_pcap_safespool: 'Копирование PCAP в Safe Spool',
  can_messages: 'Журнал MESSAGE',
  can_view_content_message: 'Содержимое MESSAGE',
  can_view_message_url: 'URL в MESSAGE',
  can_write_cdr: 'Удаление записей CDR',
  can_tracker: 'Обращения',
  can_activecalls_map: 'Карта активных звонков',
  can_sip_msg: 'OPTIONS, SUBSCRIBE и NOTIFY',
  can_ss7: 'SS7 / ISUP',
  can_livesniffer: 'Захват SIP',
  can_alerts_edit: 'Изменение оповещений',
  can_alerts_show_sent: 'Отправленные оповещения',
  can_reports_edit: 'Изменение отчётов',
  can_reports_show_sent: 'Отправленные отчёты',
  can_cdr_share_local_public: 'Публичные ссылки на CDR',
  can_cdr_share_local_private: 'Приватные ссылки на CDR',
  can_cdr_share_voipmonitor_org: 'Обмен CDR через voipmonitor.org',
  can_ipacc: 'Учёт IP-трафика',
  can_mtr: 'Диагностика MTR',
  can_backup_gui: 'Резервная копия GUI',
  can_edit_iplookup: 'Изменение IP Lookup',
  can_show_sql_query: 'Просмотр SQL-запросов',
  can_sensors_operations: 'Операции с сенсорами',
  can_dashboard: 'Панель мониторинга',
  can_report_functions: 'Функции отчётов',
  can_svg_paint: 'Карта сети',
  can_3d_rtp_charts: 'Трёхмерные графики RTP',
  can_network: 'Настройки сети',
  can_edit_codebooks: 'Изменение групп справочников',
  can_edit_all_templates: 'Изменение всех шаблонов',
  can_delete_all_templates: 'Удаление всех шаблонов',
}
export type NativeGrant = keyof typeof nativeGrantNames
export const nativeGrantKeys = Object.keys(nativeGrantNames) as NativeGrant[]
export const nativeGrantSections = {
  'Звонки и записи': ['can_cdr','can_write_cdr','can_write_cdr_note','can_play_audio','can_download_audio','can_see_spectrogram','can_transcribe_audio','can_show_fax','can_pcap','can_upload_pcap','can_pcap_safespool'],
  'Мониторинг': ['can_activecalls','can_activecalls_map','can_listen_active_call','can_register','can_livesniffer','can_messages','can_view_content_message','can_view_message_url','can_sip_msg','can_ss7'],
  'Статистика и отчёты': ['can_graphs','can_3d_rtp_charts','can_dashboard','can_tracker','can_reports_edit','can_reports_show_sent','can_report_functions','can_alerts_edit','can_alerts_show_sent','can_ipacc'],
  'Обмен и шаблоны': ['can_cdr_share_local_public','can_cdr_share_local_private','can_cdr_share_voipmonitor_org','can_edit_all_templates','can_delete_all_templates'],
  'Система и сеть': ['can_sensors_operations','can_network','can_svg_paint','can_mtr','can_edit_iplookup','can_edit_codebooks','can_backup_gui','can_show_sql_query'],
} satisfies Record<string,NativeGrant[]>

export const captureOptions = [
  {bit:2,label:'По IP'}, {bit:4,label:'По телефонному номеру'},
  {bit:8,label:'По домену'}, {bit:16,label:'По SIP-заголовку'},
] as const
// GUI 2026.9.2 uses 1 for all types, otherwise a mask of the four individual bits.
export const captureMask = z.int().min(0).max(30).refine(n=>n===1 || !(n&1))
export function toggleCapture(mask:number,bit:number) {
  const next=(mask===1 ? 30 : mask)^bit
  return next===30 ? 1 : next
}

export const nativeAuditMode = z.union([z.literal(0),z.literal(1),z.literal(2)])
export const auditModes = ['Выкл.','Вкл.','Авто'] as const

export const loginFields = {
  max_bad_login_attempt:{label:'Лимит ошибок входа',max:100},
  password_expiration_days:{label:'Срок пароля, дней',max:365},
  relogin_after_inactivity:{label:'Повторный вход, мин',max:65535},
  logout_after_inactivity:{label:'Выход, мин',max:65535},
} as const
export type LoginField = keyof typeof loginFields
export const loginKeys = Object.keys(loginFields) as LoginField[]
const loginSettings = z.partialRecord(z.enum(loginKeys),z.int().positive().nullable())
  .refine(settings=>loginKeys.every(k=>settings[k]==null || settings[k]<=loginFields[k].max))
export type LoginSettings = z.infer<typeof loginSettings>

export const restrictionColumns={
  ips:'ip',numbers:'number',domains:'domain',vlans:'vlan',proxy:'ip_with_proxy',combine:'ip_number_domain_or',
} as const
export type RestrictionField=keyof typeof restrictionColumns
export const restrictionKeys=Object.keys(restrictionColumns) as RestrictionField[]
export const restrictionLists=[
  {key:'ips',label:'SIP IP / CIDR',example:'192.0.2.1, 198.51.100.0/24'},
  {key:'numbers',label:'Номера',example:'1001, +7495%'},
  {key:'domains',label:'SIP-домены',example:'pbx.example.org, sip.example.org'},
  {key:'vlans',label:'VLAN ID (−1, 0–4094)',example:'12, 34'},
] as const

export function restrictionList(value:string) {
  return stockEntries(value).join(',')
}
// Separators of the VLAN list were not observed in the stock GUI. Only commas and new lines are accepted.
export function vlanEntries(value:string) {
  return scopeList(value.trim().replace(/\r?\n/g,','))
}
function stockList(key:'ips'|'numbers'|'domains') {
  return stockListText.refine(value=>nativeVisibilitySchema.shape[key].safeParse(restrictionList(value)).success)
}
const vlanList=z.string().max(1024).regex(/^[0-9, \r\n-]*$/).refine(value=>{
  const ids=vlanEntries(value)
  return value==='' || (ids.length>0 && ids.every(validVlanId))
})
export const nativeRestrictions=z.strictObject({
  ips:stockList('ips'),numbers:stockList('numbers'),domains:stockList('domains'),vlans:vlanList,
  proxy:z.boolean(),combine:z.enum(['all','any']),
})
export type NativeRestrictions=z.infer<typeof nativeRestrictions>
export const emptyRestrictions:NativeRestrictions={ips:'',numbers:'',domains:'',vlans:'',proxy:false,combine:'all'}

export function reasonFits(value:string,latin1:boolean) {
  return !/[\uD800-\uDFFF]/.test(value) && (!latin1 || !/[^\x00-\xff]/.test(value))
}
// sensorId is sensors.id, never the number stored in a CDR.
const bindingId=z.int().positive().max(2147483647)
export const bindingLimit=20
export const sensorBindings=z.array(z.strictObject({
  id:bindingId.optional(), sensorId:bindingId,
  description:z.string().max(256).regex(/^[^\p{Cc}\p{Cs}]*$/u),
})).max(bindingLimit).refine(rows=>{
  const ids=rows.flatMap(row=>row.id?[row.id]:[])
  return new Set(ids).size===ids.length && new Set(rows.map(row=>row.sensorId)).size===rows.length
})
export type SensorBinding=z.infer<typeof sensorBindings>[number]
export type BindingSensor={id:number, number:number, name:string|null}
export type BindingRights={
  add:boolean, insertDescription:boolean, editDescription:boolean, editSensor:boolean, remove:boolean, latin1:boolean
}
export function effectiveSensorCount(own:SensorBinding[],group:SensorBinding[]=[]) {
  return new Set([...own,...group].map(row=>row.sensorId)).size
}

const base = {
  headerRules:headerChanges.optional(),
  bindings:sensorBindings.optional(),
  restrictions:nativeRestrictions.partial().optional(),
  loginIps:z.string().refine(value=>nativeLoginIps.safeParse(value).success).optional(),
  blockedReason:z.string().max(1024).refine(v=>reasonFits(v,false) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)).optional(),
  login:loginSettings.optional(),
  auditMode:nativeAuditMode,
  captureRules:captureMask,
  id:z.int().positive().optional(),
  revision:z.string().regex(/^[0-9a-f]{64}$/),
  enabled:z.boolean(),
  grants:z.array(z.enum(nativeGrantKeys)).max(nativeGrantKeys.length).refine(rows=>new Set(rows).size===rows.length),
}
export const nativeChange = z.discriminatedUnion('kind',[
  z.strictObject({ ...base, kind:z.literal('user'), name:nativeUsername, group:z.int().positive().nullable(),
    passwordExpired:z.boolean().optional(), email:accountEmail, password:passphrase.optional(),
    // users.name, "Name" in the stock user form. The form does not accept an empty value.
    // The stock column is three-byte utf8, so nothing outside the Basic Multilingual Plane.
    fullName:z.string().min(1).max(256).refine(v=>v===v.trim() && !/[\x00-\x1f\x7f-\x9f\uD800-\uDFFF]/.test(v)).optional(),
    administrator:z.boolean().optional(),
    // Stock user form: "Require 2FA authentication" and "2FA secret state → Remove current secret".
    require2fa:z.boolean().optional(), removeOtp:z.literal(true).optional() }),
  z.strictObject({ ...base, kind:z.literal('group'),
    name:z.string().trim().min(1).max(32).regex(/^[^\p{Cc}]+$/u) }),
]).refine(row=>row.kind!=='user' || ((!!row.id || !!row.password) && !(row.administrator && row.group) && (!row.group || (!row.restrictions && !row.headerRules && row.loginIps===undefined && !row.login && !row.grants.length && !row.captureRules && !row.auditMode))))

export type NativeChange = z.infer<typeof nativeChange>
const removalTarget={id:z.int().positive(),kind:z.enum(['user','group']),revision:base.revision}
export const nativeRemoval=z.union([
  z.strictObject({...removalTarget,action:z.literal('prepareDelete')}),
  z.strictObject({...removalTarget,action:z.literal('delete'),confirmation:base.revision,
    reassign:z.int().positive().optional(),disposition:z.enum(['unassign','erase']).optional()})
    .refine(v=>!(v.reassign && v.disposition)),
])
export type NativeRemoval=z.infer<typeof nativeRemoval>
export type RemovalPlan={
  id:number, kind:'user'|'group', confirmation:string,
  counts:Record<string,number>, blockers:string[], alerts:string[], reports:string[], transfer:boolean, erase:boolean,
}
export const nativeUpdate = z.union([nativeChange,nativeRemoval,z.strictObject({
  kind:z.literal('user'), action:z.literal('unblock'), id:z.int().positive(), revision:base.revision,
})])
export type NativeUpdate = z.infer<typeof nativeUpdate>
export type NativeStatusRights = { loginIps:boolean, blockedReason:boolean, passwordExpired:boolean, fullName:boolean, require2fa:boolean }
export type NativeEntry = {
  factor?:'required'|'enrolled'|'both'
  signIn?:('Google'|'Microsoft'|'REMOTE_USER')[]
  headerRules?:Partial<Record<HeaderSource,HeaderRow[]|null>>,
  bindings?:SensorBinding[]|null,
  restrictions?:NativeRestrictions|null,
  loginIps?:string, blockedReason?:string|null, passwordExpired?:boolean, hideChangePassword?:boolean,
  fullName?:string,
  login:LoginSettings, id:number, name:string, group:number|null, email:string|null, enabled:boolean,
  auditMode:z.infer<typeof nativeAuditMode>, captureRules:number, grants:NativeGrant[], protected:boolean, administrator:boolean }
export type NativeDirectory = {
  headerCatalog:HeaderCatalog
  removal?:RemovalPlan
  sensorCatalog:BindingSensor[]|null
  revision:string
  canUnblock:boolean
  users:NativeEntry[]
  groups:NativeEntry[]
  rights: Record<'user'|'group',{
    headerEdit:HeaderSource[], headerCreate:HeaderSource[],
    bindings:BindingRights|null,
    restrictionEdit:RestrictionField[], restrictionCreate:RestrictionField[],
    latin1Reason:boolean, latin1Name:boolean, statusCreate:NativeStatusRights, statusEdit:NativeStatusRights,
    remove?:boolean, create:boolean, edit:boolean, complete:boolean, loginCreate:LoginField[], loginEdit:LoginField[],
    adminCreate:boolean, adminEdit:boolean, otpRemove:boolean }>
}
