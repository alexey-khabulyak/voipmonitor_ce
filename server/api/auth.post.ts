import { z } from 'zod'
import { nativeUsername, passphrase } from '../../shared/access'
import { markAudit } from '../utils/audit-http'
import { oidcCookie, oidcLifetime } from '../utils/native-oidc'

const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('login'), name: nativeUsername, password: z.string().min(1).max(128).refine(v => !!v.trim()), otp: z.string().max(16).optional(),
    setup: z.strictObject({ key: z.string().regex(/^[A-Z2-7]{16}$/), code: z.string().max(16) }).optional() }),
  z.strictObject({ action: z.literal('external') }),
  z.strictObject({ action: z.literal('oidc'), provider: z.enum(['google','microsoft']) }),
  z.strictObject({ action: z.literal('renew'), name: nativeUsername, current: z.string().min(1).max(128), password: passphrase, otp: z.string().max(16).optional() }),
  z.strictObject({ action: z.literal('password'), current: z.string().min(1).max(128), password: passphrase, otp: z.string().max(16).optional() }),
  z.strictObject({ action: z.literal('otp'), current: z.string().min(1).max(128), key: z.string().regex(/^[A-Z2-7]{16}$/), code: z.string().max(16), otp: z.string().max(16).optional() }),
  z.strictObject({ action: z.literal('logout') }),
])

export default defineEventHandler(async event => {
  const body = request.safeParse(await readBody(event))
  if (!body.success) throw createError({ statusCode: 400 })
  const input = body.data
  const ip = authClient(event)
  return authResult(async () => {
    const token = sessionToken(event)
    if (input.action==='oidc') {
      const oidc=authOidc(event)
      if (!oidc || identities.identify(token)) throw new AccessError(401)
      const {url,browser}=await oidc.start(input.provider,ip,getCookie(event,oidcCookie))
      setCookie(event,oidcCookie,browser,{secure:true,httpOnly:true,path:'/',sameSite:'lax',maxAge:oidcLifetime})
      return {url}
    }
    if (input.action==='renew') {
      markAudit(event,{action:'password'})
      await identities.renew(ip,input.name,input.current,input.password,getHeader(event,'user-agent') ?? '',input.otp)
      identities.logout(token)
      sessionCookie(event,'')
      return {ok:true}
    }
    markAudit(event, { action: input.action==='external' ? 'login' : input.action==='otp' ? 'password' : input.action })
    if (input.action === 'login' || input.action==='external') {
      const next = input.action==='external' ? await identities.signInExternal(ip,authExternal(event),getHeader(event,'user-agent')??'') :
        await identities.login(ip, input.name, input.password, {agent:getHeader(event,'user-agent') ?? '',token,otp:input.otp,setup:input.setup})
      await completeSignIn(event,next)
    } else {
      event.context.identity = identities.identify(token)
      if (input.action === 'otp') await identities.otp(token, ip, input.current, { key:input.key, code:input.code, currentCode:input.otp }, getHeader(event,'user-agent') ?? '')
      else if (input.action === 'password') await identities.password(token, ip, input.current, input.password,getHeader(event,'user-agent') ?? '',input.otp)
      else {
        const account=event.context.identity
        identities.logout(token)
        // Never keep a session open on an audit storage failure.
        if(account?.provider==='voipmonitor') {
          try { await recordNativeActivity(database(),account,{activity:92}) }
          catch { console.error('VoIPmonitor logout audit unavailable') }
        }
      }
      sessionCookie(event, '')
    }
    return { ok: true }
  })
})
