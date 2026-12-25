import { createError, getHeader, setResponseHeaders, type H3Event } from 'h3'
import { z } from 'zod'
import { attachmentLimit,type AttachmentInput } from '../../shared/nativeAttachment.ts'

export function attachmentBytes(file:AttachmentInput) {
  const bytes=Buffer.from(file.data,'base64')
  if(!bytes.length || bytes.length>attachmentLimit || bytes.toString('base64')!==file.data)
    throw createError({statusCode:400,statusMessage:'Invalid attachment'})
  return bytes
}

export function checkAttachmentRequest(event:H3Event,limit=1048576) {
  const size=Number(getHeader(event,'content-length'))
  if(!Number.isSafeInteger(size) || size<=0 || size>limit || getHeader(event,'transfer-encoding'))
    throw createError({statusCode:413})
}

export const attachmentId=z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2147483647))

export type AttachmentRow={name:string|null,size:number|null,content:Buffer|null}

export function attachmentName(name:string) {
  const base=(name.split(/[\\/]/).pop() || '').replace(/[\p{Cc}\p{Cf}\p{Surrogate}<>:"|?*]/gu,'_').trim()
  return base && !/^\.+$/.test(base) ? base : 'attachment.bin'
}

export function attachmentResponse(event:H3Event,row?:AttachmentRow) {
  if(!row?.name || !Buffer.isBuffer(row.content) || row.size!==row.content.length)
    throw createError({statusCode:404,statusMessage:'Attachment unavailable'})
  const name=encodeURIComponent(attachmentName(row.name)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
  setResponseHeaders(event,{
    'content-type':'application/octet-stream',
    'content-disposition':"attachment; filename=\"attachment.bin\"; filename*=UTF-8''"+name,
    'content-security-policy':"default-src 'none'; sandbox",
    'x-content-type-options':'nosniff',
  })
  return row.content
}
