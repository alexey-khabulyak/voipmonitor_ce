import { z } from 'zod'
import type { CallKey } from './cdrLinks.ts'
import { validCallDate } from './callDate.ts'
import { attachmentInput } from './nativeAttachment.ts'

const key=z.strictObject({
  ID:z.string().regex(/^[1-9]\d{0,19}$/).refine(v=>v.length<20||v<='18446744073709551615'),
  calldate:z.string().refine(validCallDate),
})
const id=z.int().min(1).max(2147483647)
// Allow comparisons without storing an HTML tag opener in the shared tracker.
const plain=z.string().trim().refine(value=>!/<[a-zA-Z/!?]/.test(value)).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/)
const fields=z.strictObject({
  title:plain.min(1).max(255),description:plain.max(8000),status:id,category:id,
  assigned:id.nullable(),priority:z.int().min(-128).max(127),
  deadline:z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/).refine(validCallDate).nullable(),
})
const current={id,version:z.string().regex(/^[a-f0-9]{64}$/)}
export const nativeTicketChange=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('create'),fields,call:key.optional()}),
  z.strictObject({action:z.literal('edit'),...current,fields}),
  z.strictObject({action:z.literal('comment'),...current,body:plain.min(1).max(8000),file:attachmentInput.optional()}),
  z.strictObject({action:z.literal('link'),...current,call:key}),
])
export const ticketSearch=z.strictObject({
  id:z.coerce.number().pipe(id).optional(),page:z.coerce.number().int().min(1).max(100000).default(1),
  q:z.string().trim().max(100).default(''),status:z.union([z.literal('open'),z.literal('all'),z.coerce.number().pipe(id)]).default('open'),
  category:z.coerce.number().pipe(id).optional(),assigned:z.coerce.number().pipe(id).optional(),
  cdr:key.shape.ID.optional(),date:key.shape.calldate.optional(),
}).refine(v=>!!v.cdr===!!v.date)
export type NativeTicketChange=z.infer<typeof nativeTicketChange>
export type TicketSearch=z.infer<typeof ticketSearch>
export type TrackerFields=z.infer<typeof fields>
export type TrackerOption={id:number,name:string,preferred?:number}
export type TrackerRow=Omit<TrackerFields,'description'> & {id:number,creator:string,updated:string,assignee:string|null}
export type TrackerDetail=TrackerRow & {
  version:string,description:string,canEdit:boolean,canComment:boolean,canDownload:boolean,canAttach:boolean,
  comments:{id:number,author:string,at:string,title:string,body:string,file:string|null}[],
  changes:{id:number,author:string,at:string,field:string,before:string|null,after:string|null}[],
  calls:CallKey[],
}
export type TrackerPage={
  rows:TrackerRow[],total:number,item?:TrackerDetail,statuses:TrackerOption[],categories:(TrackerOption & {write:boolean})[],
  priorities:TrackerOption[],agents:TrackerOption[],me:number
}
