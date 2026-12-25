import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { CallKey } from '../../shared/cdrLinks.ts'
import { validCallDate } from '../../shared/callDate.ts'
import type { ShareOptions } from './share-store.ts'

// A protected link is self-contained. Never look it up in the local UI database.
// Bind the random password as associated data, so neither part alone opens it.
const ephemeral=randomBytes(32)
export function nativeShareKey() {
  const value=process.env.VOIPUI_SHARE_KEY
  if(!value) return ephemeral
  if(!/^[a-f0-9]{64}$/i.test(value)) throw new Error('Invalid share key')
  return Buffer.from(value,'hex')
}
const payload=z.strictObject({
  uid:z.int().positive(),id:z.string().regex(/^[1-9]\d{0,19}$/),date:z.string().refine(validCallDate),
  expires:z.int(),anonIps:z.boolean(),rtp:z.boolean(),
})

export function issueNativeShare(uid:number,key:CallKey,options:ShareOptions,now=Date.now()) {
  const password=randomBytes(18).toString('base64url'),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',nativeShareKey(),iv)
  cipher.setAAD(Buffer.from('cdr1:'+password))
  const expires=now+options.validDays*86400000
  const body=payload.parse({uid,id:key.ID,date:key.calldate,expires,anonIps:options.anonIps,rtp:options.rtp})
  const bytes=Buffer.concat([iv,cipher.update(JSON.stringify(body)),cipher.final(),cipher.getAuthTag()])
  return {id:randomUUID(),token:'cdr1.'+bytes.toString('base64url'),password,expires}
}

export function openNativeShare(token:string,password:string,now=Date.now()) {
  if(!/^cdr1\.[\w-]{80,512}$/.test(token) || !/^[\w-]{24}$/.test(password)) return
  try {
    const bytes=Buffer.from(token.slice(5),'base64url')
    if(bytes.toString('base64url')!==token.slice(5)) return
    const decipher=createDecipheriv('aes-256-gcm',nativeShareKey(),bytes.subarray(0,12))
    decipher.setAAD(Buffer.from('cdr1:'+password))
    decipher.setAuthTag(bytes.subarray(-16))
    const row=payload.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString()))
    if(row.expires>now) return row
  } catch { return }
}
