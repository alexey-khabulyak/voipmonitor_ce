import { z } from 'zod'
import type { SipMessage } from './sipFlow.ts'

export const sipTypes = ['INVITE','REGISTER','OPTIONS','SUBSCRIBE','MESSAGE','NOTIFY'] as const
export const captureLimit = 500
export const captureOptions = z.strictObject({
  sensor:z.int().min(1).max(65535),
  ip:z.union([z.literal(''),z.ipv4().refine(ip=>ip !== '0.0.0.0')]),
  port:z.int().min(1).max(65535).nullable(),
  number:z.string().regex(/^[0-9+*#]{0,15}$/),
  type:z.union([z.literal(''),z.enum(sipTypes)]),
  seconds:z.union([z.literal(15),z.literal(30),z.literal(60),z.literal(120)])
}).refine(value=>!!(value.ip || value.number || value.type))
export type CaptureOptions = z.infer<typeof captureOptions>
export type MaskedCaptureRow = Pick<SipMessage,'time'|'from'|'to'|'transport'|'captureSource'|'code'|'method'>
  & { masked:true, caller:string, called:string }
export type CaptureRow = (SipMessage & { masked?:false, callId:string }) | MaskedCaptureRow
export type CaptureEnd = 'unavailable' | 'denied' | 'busy' | 'error' | 'expired' | 'stopped' | 'limit' | 'unconfirmed'
export const pcapLifetime = 300
export type CaptureFrame = { state:'running', seconds:number } | { state:'data', rows:CaptureRow[], skipped:number, packets:number }
  | { state:'done', reason:CaptureEnd } | { state:'pcap-error' }
