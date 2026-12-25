import { z } from 'zod'
import { captureRule, ruleKinds, type RuleKind } from './capture.ts'

export const actionLimits={
  sip:1,rtp:2,wav:4,skip:1,rtcp:1,rtp_video:3,graph:1,audio_transcribe:1,audiograph:1,
  register:3,options:3,notify:3,subscribe:3,dtmf:3,mrcp:1,bfcp:1,hide_message:1,
} as const
export type ActionKey=keyof typeof actionLimits
export const actionKeys=Object.keys(actionLimits) as ActionKey[]
export const actionNames:Record<ActionKey,string>={
  sip:'SIP',rtp:'RTP',wav:'Аудио',skip:'Пропустить',rtcp:'RTCP',rtp_video:'RTP Video',graph:'График',
  audio_transcribe:'Транскрипция',audiograph:'Аудиограмма',register:'REGISTER',options:'OPTIONS',notify:'NOTIFY',
  subscribe:'SUBSCRIBE',dtmf:'DTMF',mrcp:'MRCP',bfcp:'BFCP',hide_message:'Скрыть MESSAGE',
}
export function actionLabel(key:ActionKey,n:number|null) {
  if(n===null) return 'Глобальная настройка'
  if(n<2) return n?'Вкл.':'Выкл.'
  if(key==='wav') return n===2?'WAV':n===3?'OGG':'MP3'
  if(key==='rtp'||key==='rtp_video') return n===2?'Только заголовки':'Только CDR'
  return n===2?'Только БД':'Только PCAP'
}
const masks={ip:2,number:4,domain:8,header:16}
export function allowedKinds(mask:number) {
  return ruleKinds.filter(k=>mask===1 || (Number.isInteger(mask)&&mask>0&&mask<=30&&!(mask&1)&&!!(masks[k]&mask)))
}
const id=z.int().positive()
const actions=z.record(z.enum(actionKeys),z.int().nonnegative().nullable()).refine(a=>
  actionKeys.every(key=>a[key]===null || a[key]!<=actionLimits[key]) && actionKeys.some(k=>a[k]!==null))
export const ruleData=z.strictObject({
  kind:z.enum(ruleKinds),enabled:z.boolean(),value:z.string().min(1).max(128),
  direction:z.int().min(0).max(2),header:z.string().max(63),mode:z.enum(['strict','prefix']),
  note:z.string().max(1024).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/),
  sensorIds:z.array(id).max(500).refine(ids=>new Set(ids).size===ids.length),actions,
}).refine(row=>{
  if(row.kind==='header'?row.direction!==0:row.header!==''||row.mode!=='strict') return false
  // Use the same condition syntax as the local editor. Actions are validated separately.
  return captureRule.safeParse({kind:row.kind,value:row.value,enabled:row.enabled,sip:1,rtp:null,wav:null,skip:null,
    ...row.kind==='header'?{header:row.header,mode:row.mode}:{direction:row.direction}}).success
})
export type RuleData=z.infer<typeof ruleData>
const revision=z.string().regex(/^[a-f0-9]{64}$/)
export const stockChange=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),revision,id:id.optional(),data:ruleData}),
  z.strictObject({action:z.literal('remove'),revision,id,kind:z.enum(ruleKinds)}),
  z.strictObject({action:z.literal('reload'),revision}),
])
export type StockChange=z.infer<typeof stockChange>
export type RuleRights={add:boolean,edit:boolean,remove:boolean,bindings:boolean,keys:ActionKey[]}
export type RuleList={
  revision:string,sensors:{pk:number,id:number,name:string}[],rights:Partial<Record<RuleKind,RuleRights>>,
  rows:{id:number,kind:RuleKind,data:RuleData|null}[],reload:boolean
  skippedSensors?:number[]
}
