import { z } from 'zod'
import { nativeRecipients } from './mail.ts'

export const alertKinds={2:'Ответ SIP',5:'CPS',7:'ASR (%)',15:'Нет звонков',16:'ACD (с)',54:'PDD (с)'} as const
const id=z.int().positive().max(2147483647)

// GUI 2026.9.2.901 → Alerts → SIP response. 4 or 4XX is a class, 481 one code,
// !200 excludes, values are separated by comma or space. Other spellings stay
// read-only instead of being evaluated as a simpler rule.
export function sipResponseTerms(input:string) {
  const items=input.split(/[\s,]+/).filter(Boolean)
  if(input.length>255 || !items.length || items.length>12) return null
  const terms:{exclude:boolean,first:number,last:number}[]=[]
  for(const item of items) {
    const part=/^(!?)([1-6])(?:XX|(\d\d))?$/.exec(item)
    if(!part) return null
    const first=Number(part[2]+(part[3]??'00'))
    terms.push({exclude:!!part[1],first,last:part[3]?first:first+99})
  }
  return terms
}
const minutes=z.int().min(1).max(1440)
export const guiAlert=z.strictObject({
  name:z.string().trim().min(1).max(128).regex(/^[^\x00-\x1f<>]+$/),
  kind:z.literal([1,2,5,7,15,16,54]),every:minutes,delay:z.int().min(0).max(1440),
  threshold:z.int().min(0).max(1000000),minCalls:z.int().min(0).max(1000000),
  code:z.string().trim().refine(v=>!!sipResponseTerms(v)),connected:z.boolean(),basis:z.enum(['calldate','callend']),
  addresses:nativeRecipients,group:id.nullable(),private:z.boolean(),disabled:z.boolean(),
}).refine(r=>!(r.kind===7 && r.threshold>100 || r.kind===15 && (r.threshold<1 || r.threshold>1440)))
export type GuiAlert=z.infer<typeof guiAlert>
const editableAlert=guiAlert.refine(r=>r.kind!==1)
const existing={id,version:z.string().regex(/^[a-f0-9]{64}$/)}
export const alertCommand=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('create'),rule:editableAlert.refine(r=>r.disabled)}),
  z.strictObject({action:z.literal('edit'),...existing,rule:editableAlert}),
  z.strictObject({action:z.literal(['delete','preview','send','purge']),...existing}),
])
export type AlertCommand=z.infer<typeof alertCommand>
export type GuiAlertRow={id:number,name:string,kind:number,disabled:boolean,last:string|null,version:string,
  filtered:boolean,issue:'unsupported'|'smtp'|'recipients'|'partial'|null,
  rule:GuiAlert|null,editable:boolean,canDelete:boolean,canPurge:boolean,ready:boolean}
export type GuiAlertState={rules:GuiAlertRow[],groups:{id:number,name:string}[],allowed:string[],
  history:{id:number,ruleId:number,name:string,time:string,subject:string,to:string,body:string}[]}
export type AlertResponse={id:number,text?:string,status?:'accepted'|'partial'|'failed'|'unknown'|'unarchived'}

export function alertCondition(r:GuiAlert) {
  if(r.kind===15) return '0 / '+r.threshold+' min'
  return (r.kind===2 ? r.code+' ' : '')+(r.kind===7 || r.kind===16 ? '< ' : '> ')+r.threshold
}

export function triggered(rule:GuiAlert,count:number,value:number|null) {
  if(rule.kind===15) return count===0
  if(value===null || !Number.isFinite(value)) return false
  if(rule.kind===1 || rule.kind===2 || rule.kind===5) return value>rule.threshold
  return count>rule.minCalls && (rule.kind===54 ? value>rule.threshold : value<rule.threshold)
}
