import { existsSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import nodemailer from 'nodemailer'
import { z } from 'zod'
import { nativeRecipients, type DeliveryResult } from '../../shared/mail.ts'

const smtp = z.strictObject({
  host: z.union([z.hostname(), z.ipv4(), z.ipv6()]),
  port: z.int().min(1).max(65535),
  security: z.enum(['tls', 'starttls', 'loopback']),
  auth: z.strictObject({ user: z.string().min(1), pass: z.string().min(1) }).optional(),
  from: z.email().max(254),
  recipients: nativeRecipients,
}).refine(v => v.security !== 'loopback' || (!v.auth && ['127.0.0.1', '::1'].includes(v.host)))

// Only the destination list may leave this module. Read again before each attempt
// so a removed address cannot receive mail from an old queue entry.
function configuration() {
  const dir = process.env.CREDENTIALS_DIRECTORY
  const path = process.env.VOIPUI_SMTP_FILE || (dir && join(dir, 'smtp.json'))
  // Explicit opt-in for the local MTA used by the original GUI. A broken
  // credential must never silently switch the relay to a different host.
  if (!process.env.VOIPUI_SMTP_FILE && (!path || !existsSync(path)) && process.env.VOIPUI_LOCAL_MAIL_FROM) {
    const local=smtp.safeParse({host:'127.0.0.1',port:25,security:'loopback',
      from:process.env.VOIPUI_LOCAL_MAIL_FROM,
      recipients:(process.env.VOIPUI_LOCAL_MAIL_RECIPIENTS??'').split(',').map(s=>s.trim())})
    return local.success ? local.data : undefined
  }
  if (!path) return
  try { return smtp.parse(JSON.parse(readFileSync(path, 'utf8'))) }
  catch { return }
}

export function smtpRecipients() {
  return configuration()?.recipients ?? []
}

function mailFailure(error: unknown, dataRequested: boolean): DeliveryResult {
  const { responseCode, code } = (error ?? {}) as { responseCode?: number, code?: string }
  if (responseCode && Number.isInteger(responseCode)) {
    if (responseCode >= 400 && responseCode < 500) return { status: 'temporary', code: responseCode }
    if (responseCode >= 500 && responseCode < 600) return { status: 'rejected', code: responseCode }
  }
  if (!dataRequested && code && ['EDNS','ECONNREFUSED','ESOCKET','ECONNECTION','ETIMEDOUT'].includes(code))
    return { status: 'temporary' }
  if (code === 'EAUTH' || code === 'ETLS' || code === 'EENVELOPE') return { status: 'failed' }
  // A lost reply after DATA can mean that the relay has already accepted the message.
  return { status: 'unknown' }
}

export function retryDeliveryAt(result: DeliveryResult, attempts: number, now: number) {
  const delay = [5, 30][attempts - 1]
  return result.status === 'temporary' && delay ? now + delay * 60000 : undefined
}

type MailMessage = {
  subject: string, text: string, html?:string,
  attachments?: { filename: string, content: Buffer, contentType: string }[]
}

export async function sendSmtpMail(recipient: string, message: MailMessage): Promise<DeliveryResult> {
  const config = configuration()
  if (!config?.recipients.includes(recipient)) return { status: 'unavailable' }
  // Observe only the SMTP phase on the actual delivery connection. Never
  // record protocol lines, credentials, recipients or message contents.
  let dataRequested = false
  const transport = nodemailer.createTransport({
    transactionLog: true,
    logger: {
      debug(meta: { tnx?: string }, line: string) {
        if (meta.tnx === 'client' && line === 'DATA') dataRequested = true
      },
    },
    host: config.host, port: config.port, auth: config.auth,
    secure: config.security === 'tls', requireTLS: config.security === 'starttls',
    ignoreTLS: config.security === 'loopback', tls: { rejectUnauthorized: true },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000,
    disableFileAccess: true, disableUrlAccess: true,
  })
  try {
    await transport.sendMail({
      from: config.from, to: recipient,
      ...message,
    })
    return { status: 'accepted' }
  } catch (error) {
    return mailFailure(error, dataRequested)
  } finally { transport.close() }
}
