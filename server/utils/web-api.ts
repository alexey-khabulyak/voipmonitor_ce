import { mayShare } from './share-store.ts'
import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import { sql } from 'kysely'
import { z } from 'zod'
import { nativeUsername, type Permission } from '../../shared/access.ts'
import { isDynamicHeader, isFixedHeader } from '../../shared/cdrHeaders.ts'
import { panelParams } from './panel-request.ts'
import { recordKey } from './call-key.ts'

const time=z.string().regex(/^\d{4}-\d\d-\d\d(?: \d\d:\d\d:\d\d)?$/)
  .transform(v=>v.length===10?v+' 00:00:00':v).pipe(recordKey.shape.calldate)
const id=z.union([z.int().positive().transform(String),recordKey.shape.ID])
const callId=z.string().min(1).max(255)
const text=z.string().min(1).max(128)
const flag=z.literal([0,1,'0','1',false,true]).transform(v=>v===true||v===1||v==='1')
// A number or its decimal text, as a form sends it. z.coerce would also turn
// null, "", [] and true into 0 or 1 and answer for a sensor nobody asked about.
const whole=z.union([z.number(),z.string().regex(/^\d{1,9}$/).transform(Number)])
const sensor=whole.pipe(z.int().min(0).max(65535))
const batch=z.array(id).min(1).max(10).refine(ids=>new Set(ids).size===ids.length)
const byId=z.strictObject({cdrId:z.union([id,batch]),zip:flag.optional()})
const byCall=z.strictObject({callId,zip:flag.optional(),cidMerge:flag.optional()})
const cidInterval=z.union([z.int(),z.string().regex(/^[1-9]\d{0,9}$/).transform(Number)]).pipe(z.int().positive().max(2147483647)).optional()
const recording={
  ogg:flag.optional(),
  saveaudio_afterconnect:z.enum(['yes','no']).optional(),
  calldate:z.union([z.iso.date(),recordKey.shape.calldate]).optional(),
}
const customHeaders=z.string().max(1536).transform(v=>v.split(',').map(name=>name.trim()))
  .pipe(z.array(z.string().refine(name=>isFixedHeader(name)||isDynamicHeader(name))).min(1).max(27))
  .refine(names=>new Set(names.map(name=>name.toLowerCase())).size===names.length)
const share={rtp:flag.default(false),sip_history:flag.default(false),anonIps:flag.default(true),
  validDays:whole.pipe(z.int().min(1).max(365)).default(1)}
const paging={offset:whole.pipe(z.int().min(0).max(1000000)).default(0),size:whole.pipe(z.int().min(1).max(500)).default(100)}
// The original ends a date without a time at the end of that day. Only the stock-database handler uses the mark.
const summaryParams=z.preprocess(value=>value && typeof value==='object' && !Array.isArray(value)
  ? {...value,dateOnlyTo:typeof (value as {datetime_to?:unknown}).datetime_to==='string' && (value as {datetime_to:string}).datetime_to.length===10} : value,
z.strictObject({
  dateOnlyTo:z.boolean(),
  report_name:z.string().min(1).max(100).regex(/^[^\p{Cc}]+$/u).refine(name=>name===name.trim()),
  datetime_from:time,datetime_to:time,
  json:flag.optional(),html:flag.optional(),png:flag.optional(),pdf:flag.optional(),
  verbose:flag.default(false),force:flag.default(false),
}).refine(p=>[p.json,p.png,p.pdf,p.html].filter(Boolean).length<=1)
  .refine(p=>(p.datetime_from<p.datetime_to || (p.dateOnlyTo && p.datetime_from.slice(0,10)===p.datetime_to.slice(0,10))) && p.datetime_from>='1000' &&
    Date.parse(p.datetime_to.replace(' ','T')+'Z')-Date.parse(p.datetime_from.replace(' ','T')+'Z')<=31*86400000))
export type SummaryParams=z.infer<typeof summaryParams>

const graph=z.strictObject({cdrId:id,type:z.enum(['S','P','ALL']),side:z.enum(['L','R'])})
const credentials={user:nativeUsername,password:z.string().min(1).max(128)}
export const webRequest=z.discriminatedUnion('task',[
  z.strictObject({...credentials,task:z.literal('getAudioGraph'),params:graph}),
  z.strictObject({...credentials,task:z.literal('reportSummary'),params:summaryParams}),
  z.strictObject({...credentials,task:z.literal('getVoipCalls'),params:z.strictObject({
    ...paging,customHeaders:customHeaders.optional(),startTime:time,startTimeTo:time.optional(),callEnd:time.optional(),caller:text.optional(),called:text.optional(),
    msisdn:text.optional(),id_sensor:sensor.optional(),onlyConnected:flag.optional(),callId:callId.optional(),cdrId:id.optional(),
  }).refine(p=>!p.startTimeTo||p.startTimeTo>=p.startTime)}),
  z.strictObject({...credentials,task:z.literal('listCdrIds'),params:z.strictObject(paging).prefault({})}),
  z.strictObject({...credentials,task:z.literal('getPCAP'),params:z.union([byId,byCall.extend({cidInterval})])}),
  z.strictObject({...credentials,task:z.literal('getFaxContent'),params:z.union([
    byId.extend({calldate:recording.calldate}),byCall.omit({cidMerge:true}).extend({calldate:recording.calldate}),
  ])}),
  z.strictObject({...credentials,task:z.literal('getVoiceRecording'),params:z.union([byId.extend(recording),byCall.extend(recording)])}),
  z.strictObject({...credentials,task:z.literal('listActiveCalls'),params:z.strictObject({sensorId:sensor.optional(),callId:callId.optional()}).default({})}),
  z.strictObject({...credentials,task:z.literal('getShareURL'),params:z.union([
    z.strictObject({cdrId:id,...share}),z.strictObject({callId,cidInterval,...share}),
  ])}),
])
// HTTP API 2 documents curl -d @- with a JSON object and curl's default form MIME type.
// Detect it before form decoding so +, %, & and = in credentials and Call-IDs survive.
export function webApiBody(body:string,mime:'application/json'|'application/x-www-form-urlencoded'):unknown {
  if (mime==='application/x-www-form-urlencoded' && !body.trimStart().startsWith('{')) return webForm(body)
  try { return JSON.parse(body) }
  catch { return null }
}

export function webForm(body:string) {
  const values=new URLSearchParams(body)
  if (new Set(values.keys()).size!==values.size) return null
  const fields=Object.fromEntries(values)
  if (!('params' in fields)) return fields
  try { return {...fields,params:JSON.parse(fields.params!)} }
  catch { return null }
}

// Only % is a wildcard. Keep literal underscores and escape characters intact.
export function webNumber(value:string) {
  return value.includes('%') ? ['like',value.replace(/[!_]/g,c=>'!'+c)] as const : ['=',value] as const
}
export function webMatch(field:'c.caller'|'c.called'|'c.caller_domain'|'c.called_domain'|'c.callername'|'u.ua',value:string) {
  const [op,pattern]=webNumber(value)
  return op==='=' ? sql<boolean>`${sql.ref(field)} = ${pattern}`
    : sql<boolean>`${sql.ref(field)} like ${pattern} escape '!'`
}
const required:Record<z.infer<typeof webRequest>['task']|'sip',Permission[]>={
  sip:['calls','details','sip'],
  getAudioGraph:['calls','details'],
  reportSummary:['reports','export'],
  getVoipCalls:['calls','details','export'],listCdrIds:['calls','export'],getPCAP:['calls','details','pcap'],
  getFaxContent:['calls','details','pcap'],
  getVoiceRecording:['calls','details','wav'],listActiveCalls:['live'],getShareURL:['calls','details','share','sip'],
}
export function webAllowed(user:ServerIdentity|null,task:keyof typeof required,graphType?:z.infer<typeof graph>['type']) {
  if (task==='getAudioGraph' && (!graphType || !(user?.grants.includes('play') ||
    graphType==='S' && user?.grants.includes('spectrogram')))) return false
  if(!user?.id || user.pending || !unrestrictedAccount(user)) return false
  if(user.provider!=='voipmonitor') return false
  const actions=user.nativeActions
  if(!actions) return false
  // No global webApi/export grant exists in the GUI schema. Reuse the
  // corresponding native action only, never local report stores or controls.
  if(task==='listActiveCalls') return user.grants.includes('live')
  if(actions.simpleCdr || !user.grants.includes('calls') || !user.grants.includes('details')) return false
  switch(task) {
    case 'getShareURL': return mayShare(user)
    case 'listCdrIds': return true
    case 'getVoipCalls': return !actions.noRtp
    case 'sip': return user.grants.includes('sip')
    case 'getPCAP': return user.grants.includes('pcap')
    case 'getFaxContent': return actions.fax
    case 'getVoiceRecording': return user.grants.includes('wav')
    case 'getAudioGraph': return !actions.noRtp && user.grants.includes('play')
    // The same profile that may preview the report in Reports. The original asks for no report right at all.
    case 'reportSummary': return !!actions.reportDefinitions && !!actions.reportPreview?.length
    default: return false
  }
}
