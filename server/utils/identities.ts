import { createHash, randomBytes } from 'node:crypto'
import { passphrase } from '../../shared/access.ts'
import type { ServerIdentity } from './unrestricted.ts'
import { renewNativePassword, setNativeOtp } from './native-access.ts'
import type { ExternalUser } from './native-sso.ts'
import { externalSession, mayRenewPassword, nativeSession, readNativeAccount, readExternalAccount, type NativeReader, type NativeSession } from './native-auth.ts'

const digest = (v: string) => createHash('sha256').update(v).digest('hex')
export const lifetime = 8 * 3600
export class AccessError extends Error {
  code: number
  constructor(code: number) { super('Access request rejected'); this.code = code }
}
function reject(code = 403): never { throw new AccessError(code) }

export function identityStore(native:NativeReader,
  external?:(user:ExternalUser,client?:{ip:string,agent:string})=>ReturnType<NativeReader>) {
  type Session = { web:boolean,id:string, until:number, native?:NativeSession, absolute:number,
    checking?:Promise<void>, suspended?:boolean, prompt?:{name:string,ip:string}, timer?:ReturnType<typeof setTimeout> }
  const sessions = new Map<string,Session>()
  function remove(key:string) {
    clearTimeout(sessions.get(key)?.timer)
    return sessions.delete(key)
  }
  function arm(key:string, session:Session) {
    // At most one timer per idle policy. Activity can move the deadline
    // forward, but can never extend the absolute session lifetime.
    const left=session.until-Date.now()
    if (left<=0) {
      const profile=session.native
      const end=Math.min(session.absolute,session.until+(profile?.reloginWindowMs??0))
      if (!session.web && profile?.reloginWindowMs && end>Date.now()) {
        // Keep only a login hint for this cookie and IP. Never revive the old
        // identity, even when the next login uses exactly the same profile.
        clearTimeout(session.timer)
        session.prompt={name:profile.identity.name,ip:profile.ip}
        session.native=undefined
        session.until=end
        arm(key,session)
        notify()
      } else if (remove(key)) notify()
      return
    }
    session.timer=setTimeout(()=>{
      if (sessions.get(key)===session) arm(key,session)
    },left)
    session.timer.unref()
  }
  function relogin(token:string,ip:string) {
    if (!ip) return
    const key=digest(token)
    const session=sessions.get(key)
    if (!session) return
    if (session.native && session.until<=Date.now()) arm(key,session)
    const leftMs=session.until-Date.now()
    if (session.prompt?.ip===ip && leftMs>0) return {name:session.prompt.name,leftMs}
  }
  function idleMs(token:string) {
    const session=sessions.get(digest(token))
    if (session?.native?.idleMs) return Math.max(0,session.until-Date.now())
  }
  function activity(token:string,ip:string) {
    const session=sessions.get(digest(token))
    const now=Date.now()
    if (!session?.native?.idleMs || session.suspended || session.native.ip!==ip || session.until<=now) return false
    session.until=Math.min(session.absolute,now+session.native.idleMs)
    return true
  }
  const listeners = new Set<() => void>()
  type Attempt = { at:number }
  const attempts = new Map<string, Attempt[]>()
  function notify() { for (const listener of listeners) listener() }
  function watch(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  function issue(id: string, profile:NativeSession,web=false) {
    const token = randomBytes(32).toString('hex')
    const now = Date.now()
    for (const [key,s] of sessions) if (s.until <= now) arm(key,s)
    const own = [...sessions].filter(([,session])=>session.id===id && session.web===web)
    if (own.length >= 32) {
      remove(own[0]![0])
      notify()
    }
    if (sessions.size >= 1000) reject(429)
    const absolute=Math.min(now+lifetime*1000,profile?.external?.expires ?? Infinity)
    if (!Number.isSafeInteger(absolute) || absolute<=now) reject(401)
    const key=digest(token)
    const session:Session={web,id,absolute,until:profile?.idleMs ? Math.min(absolute,now+profile.idleMs) : absolute,native:profile}
    sessions.set(key,session)
    if (profile?.idleMs) arm(key,session)
    return token
  }
  function identify(token: string,web=false): ServerIdentity | null {
    const session = sessions.get(digest(token))
    return session && !session.suspended && session.web===web && session.until>Date.now() ? session.native?.identity ?? null : null
  }
  function suspended(token:string) {
    const session=sessions.get(digest(token))
    return !!session?.suspended && !!session.native && session.until>Date.now()
  }
  async function refresh(token:string, ip:string, user?:ExternalUser,web=false) {
    const key=digest(token)
    const session=sessions.get(key)
    if (!session?.native || session.web!==web || session.until<=Date.now() || session.native.ip!==ip) return null
    const saved=session.native
    // Validate the request itself before joining a concurrent check. A trusted
    // proxy must supply the same principal on every request.
    if (saved.external && (!external || (saved.external.expires===undefined &&
        (!user || user.provider!==saved.external.provider || user.subject!==saved.external.subject)))) {
      logout(token)
      return null
    }
    // Share only the in-flight profile query for this token. Never cache a
    // completed permission check or let an old query resurrect a logged-out user.
    session.checking ??= (async()=>{
      try {
        const account=saved.external ? await external!(saved.external) : await native(saved.identity.name)
        if(sessions.get(key)!==session || session.native!==saved || session.until<=Date.now()) return
        if((saved.external ? externalSession(account,ip) : nativeSession(account,ip))?.version!==saved.version) {
          logout(token)
          return
        }
        session.suspended=false
      } catch {
        if(sessions.get(key)!==session || session.native!==saved) return
        // No access while verification is unavailable. Stop all subscriptions,
        // keeping only the opportunity to revalidate within the original timer.
        if(!session.suspended) {
          session.suspended=true
          notify()
        }
        reject(503)
      }
    })()
    const pending=session.checking
    try { await pending }
    finally { if(session.checking===pending) session.checking=undefined }
    return identify(token,web)
  }
  function logout(token: string) {
    if (remove(digest(token))) notify()
  }
  async function checked<T>(ip:string, name:string, verify:()=>Promise<T>):Promise<T> {
    const attempt = { at:Date.now() }
    const keys = ['ip:'+ip, 'account:'+name.toLowerCase()]
    const fresh = (item:Attempt)=>attempt.at-item.at<60000
    if (attempts.size>=4095) {
      for (const [key,list] of attempts) if (!list.some(fresh)) attempts.delete(key)
    }
    const recent = keys.map(key=>(attempts.get(key)??[]).filter(fresh))
    if (recent.some(list=>list.length>=8) || attempts.size+keys.filter(k=>!attempts.has(k)).length>4096)
      reject(429)
    // Count pending checks as well. A success releases its own reservation
    // without clearing anyone else's failures, even in the same millisecond.
    keys.forEach((key,i)=>attempts.set(key,[...recent[i]!,attempt]))
    let denied=false
    try { return await verify() }
    catch (error) {
      // A rejected 2FA code is a failed attempt as well.
      denied=error instanceof AccessError && (error.code===401 || error.code===422)
      throw error
    } finally {
      if (!denied) for (const key of keys) {
        const keep=attempts.get(key)?.filter(item=>item!==attempt)
        if (keep?.length) attempts.set(key,keep)
        else attempts.delete(key)
      }
    }
  }
  function revokeNative(id:string) {
    for (const [key,session] of sessions) if (session.id===id) remove(key)
    notify()
  }
  async function attemptNative(name:string,ip:string,password:string,agent:string,renewal=false,repeat=false,otp?:string,setup?:{key:string,code:string}) {
    const data=await native(name,{ip,password,agent,renewal,relogin:repeat,otp,setup})
    if (data?.user.blocked===1) {
      revokeNative('gui:'+data.user.id)
      reject(401)
    }
    return data
  }
  async function signInExternal(ip:string,user:ExternalUser|undefined,agent='') {
    if (!external || !user || !ip) reject(401)
    return checked(ip,user.subject,async()=>{
      const account=await external(user,{ip,agent})
      // No password attempt or fallback. Reuse all GUI policy checks, including
      // blocked, 2FA, password expiry, IP and sensor/party/header restrictions.
      const profile=externalSession(account,ip)
      if (!profile) reject(401)
      if(profile.identity.nativeActions) {
        delete profile.identity.nativeActions.changePassword
        delete profile.identity.nativeActions.otpSetup
      }
      return issue(profile.identity.id,{...profile,external:user})
    })
  }
  // Native API sessions are never browser or SSO sessions, even if a client
  // copies the returned SID to the browser cookie.
  function webLogin(ip:string,name:string,password:string,agent:string) {
    return checked(ip,name,async()=>{
      if(!ip || typeof password!=='string') reject(401)
      const data=await attemptNative(name,ip,password,agent)
      const profile=nativeSession(data,ip,password)
      if(!profile) reject(401)
      return issue(profile.identity.id,profile,true)
    })
  }
  function login(ip: string, name: string, password: string, client?:{agent:string,token:string,otp?:string,setup?:{key:string,code:string}}) {
    return checked(ip,name,async()=>{
      if (!ip || typeof password!=='string') reject(401)
      const repeat=client && relogin(client.token,ip)?.name.toLowerCase()===name.toLowerCase()
      const data=await attemptNative(name,ip,password,client?.agent ?? '',false,repeat,client?.otp,client?.setup)
      // The password is right and the 2FA code is missing or wrong.
      if (data?.otp==='rejected') reject(422)
      // The password is right and required 2FA has no key yet. Not a failed attempt: the form shows the setup step.
      if (data?.otp==='setup') reject(426)
      if (mayRenewPassword(data,ip,password)) reject(428)
      const profile = nativeSession(data,ip,password)
      if (!profile) reject(401)
      return issue(profile.identity.id,profile)
    })
  }
  async function renew(ip:string,name:string,current:string,next:string,agent:string,otp?:string) {
    if (!ip || !passphrase.safeParse(next).success) reject(401)
    await checked(ip,name,async()=>{
      const data=await attemptNative(name,ip,current,agent,true,false,otp)
      if (data?.otp==='rejected') reject(422)
      if (!mayRenewPassword(data,ip,current)) reject(401)
      const result=await renewNativePassword(database(),name,ip,current,next,agent,undefined,{verified:data?.otp==='verified'})
      if (result==='denied') reject(401)
      if (result==='invalid') reject(400)
      revokeNative(result)
    })
  }
  // Stock "Change User Auth" → Set / Change Two Factor Authentication, for the signed-in user.
  async function otp(token:string, ip:string, current:string, input:{key:string,code:string,currentCode?:string}, agent='') {
    const session=sessions.get(digest(token))
    const actor=identify(token)
    if(!actor?.nativeActions?.otpSetup || !session?.native || session.native.external || !ip || session.native.ip!==ip) reject(403)
    return checked(ip,actor.name,async()=>{
      const result=await setNativeOtp(database(),actor.name,ip,current,actor.id,input,agent)
      if(result==='denied') reject(401)
      if(result==='otp') reject(422)
      if(result==='code') reject(409)
      if(result==='invalid') reject(400)
      // Every session of the user ends. The next sign-in asks for a code of the new key.
      revokeNative(result)
    })
  }
  async function password(token: string, ip: string, old: string, next: string, agent='', otp?:string) {
    const session=sessions.get(digest(token))
    const actor=identify(token)
    if(!actor?.nativeActions?.changePassword || !session?.native || session.native.external ||
      !ip || session.native.ip!==ip) reject(403)
    if(!passphrase.safeParse(next).success) reject(400)
    return checked(ip,actor.name,async()=>{
      const result=await renewNativePassword(database(),actor.name,ip,old,next,agent,actor.id,{code:otp})
      if(result==='otp') reject(422)
      if(result==='denied') reject(401)
      if(result==='invalid') reject(400)
      revokeNative(result)
    })
  }
  return { identify, refresh, suspended, webLogin, idleMs, activity, relogin, login, signInExternal, renew, password, otp, logout, watch }
}

if (process.env.VOIPUI_AUTH_SOURCE !== undefined && process.env.VOIPUI_AUTH_SOURCE !== 'voipmonitor')
  throw new Error('VOIPUI_AUTH_SOURCE must be voipmonitor')
export const identities = identityStore(
  (name,attempt)=>readNativeAccount(sessionDatabase(),name,attempt),
  (user,client)=>readExternalAccount(sessionDatabase(),user,client),
)
