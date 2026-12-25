import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import { nativeUsername } from '../../shared/access.ts'
import type { Schema } from './db.ts'

const settings=z.strictObject({
  provider:z.enum(['remote','google','microsoft']),
  token:z.string().regex(/^[0-9a-f]{64}$/),
})
type Provider=z.infer<typeof settings>['provider']
export type ExternalUser={provider:Provider,subject:string,expires?:undefined}
  | {provider:Exclude<Provider,'remote'>,subject:string,expires:number}

// One server-configured issuer per site. The proxy replaces the entire header
// after authentication. Neither the issuer nor the account comes from JSON.
export function externalUser(peer:string|undefined,clientIp:string,header:string|undefined,file=process.env.VOIPUI_SSO_FILE):ExternalUser|undefined {
  if (!file || !peer || !isIP(peer) || !isIP(clientIp) || !header || header.length>320) return
  const match=/^([0-9a-f]{64}) ([!-~]+)$/.exec(header)
  if (!match) return
  try {
    const {provider,token}=settings.parse(JSON.parse(readFileSync(file,'utf8')))
    if (!timingSafeEqual(Buffer.from(token),Buffer.from(match[1]!))) return
    const subject=match[2]!
    if (provider==='remote' ? !nativeUsername.safeParse(subject).success : !z.email().max(254).safeParse(subject).success) return
    return {provider,subject}
  } catch { return }
}

export function emailOwner(accounts:{username:string,aliases:string|null}[],subject:string) {
  const matches=accounts.filter(row=>row.aliases?.split(/[,\r\n]/).some(v=>v.trim()===subject))
  const account=matches[0]?.username
  if (matches.length===1 && account && nativeUsername.safeParse(account).success && account.trim()===account) return account
}

// The original GUI first matches users.username, then the provider-specific
// Secure users field. Never use the contact email or a catch-all profile.
export async function resolveExternalUser(db:Kysely<Schema>,user:ExternalUser) {
  const {subject,provider}=user
  if (provider==='remote') return subject
  const direct=await sql<{username:string}>`select username from users where username=${subject} limit 2`.execute(db)
  if (direct.rows.length) return direct.rows.length===1 && direct.rows[0]?.username===subject ? subject : undefined
  const field=sql.ref(provider==='google' ? 'gsign_emails' : 'ms_sign_emails')
  const {rows}=await sql<{username:string,aliases:string}>`select username,${field} as aliases from users
    where locate(binary ${subject},binary ${field})>0 limit 501`.execute(db)
  if (rows.length<=500) return emailOwner(rows,subject)
}
