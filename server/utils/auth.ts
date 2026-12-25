import { clientAddress } from './ingress'
import type { H3Event } from 'h3'
import { externalUser } from './native-sso.ts'
import { markAudit } from './audit-http'
import type { Identity } from '../../shared/access'
import { AccessError, identities, lifetime } from './identities'
import { siteOidc } from './native-oidc'

export function authOidc(event:H3Event) {
  const {trustedProxy,siteHost}=useRuntimeConfig(event)
  if (!trustedProxy || event.node.req.socket.remoteAddress!==trustedProxy || getHeader(event,'x-forwarded-proto')!=='https') return
  return siteOidc(trustedProxy,siteHost)
}

export async function completeSignIn(event:H3Event,next:string) {
  const account=identities.identify(next)
  // Native login audit and login history commit before a session is issued.
  identities.logout(sessionToken(event))
  event.context.identity=account
  sessionCookie(event,next)
}

export function authCookie() {
  return useRuntimeConfig().trustedProxy ? '__Host-voipui' : 'voipui-local'
}
export function sessionToken(event: H3Event) { return getCookie(event, authCookie()) ?? '' }
export function sessionCookie(event: H3Event, token: string,name=authCookie()) {
  setCookie(event, name, token, {
    secure: !!useRuntimeConfig().trustedProxy, httpOnly: true, sameSite: 'strict', path: '/', maxAge: token ? lifetime : 0,
  })
}
export async function authResult<T>(run: () => T | Promise<T>): Promise<T> {
  try { return await run() }
  catch (error) {
    throw createError({ statusCode: error instanceof AccessError ? error.code : 503, statusMessage: 'Access request failed' })
  }
}
export function authClient(event:H3Event) {
  return clientAddress(event.node.req.socket.remoteAddress || '', useRuntimeConfig(event).trustedProxy, name => getHeader(event,name))
}
export function authExternal(event:H3Event) {
  const {trustedProxy}=useRuntimeConfig(event)
  if (!trustedProxy || event.node.req.socket.remoteAddress!==trustedProxy) return
  return externalUser(trustedProxy,authClient(event),getHeader(event,'x-voipmonitor-sso'))
}
export async function authorizeApi(event: H3Event, path: string) {
  if (Number(getHeader(event, 'content-length')) > 32768 && (path === '/api/auth' || path === '/api/native-access'))
    throw createError({ statusCode: 413 })
  if (!['GET','HEAD'].includes(event.method) && !/^application\/json(?:;|$)/i.test(getHeader(event, 'content-type') ?? ''))
    throw createError({ statusCode: 415 })
  if (path === '/api/auth') return
  if (path === '/api/shared-call' && apiRights(path,event.method,{})) {
    if (Number(getHeader(event,'content-length'))>1024) throw createError({statusCode:413})
    return
  }
  const user = await authResult(()=>identities.refresh(sessionToken(event),authClient(event),authExternal(event)))
  if (!user) throw createError({ statusCode: 401 })
  if (user.pending) throw createError({ statusCode: 403 })
  event.context.identity = user
  const query = getQuery(event)
  const rights = apiRights(path, event.method, query, !!user.scopes?.length, !!user.numberMask,user)
  if (!rights || !rights.every(k => user.grants.includes(k)) ||
      (!user.grants.includes('dtmf') && (usesDtmf(query) || getHeader(event, 'x-cdr-dtmf'))))
    throw createError({ statusCode: 403 })
}

export function checkDtmf(event: H3Event, ...filters: unknown[]) {
  const user: Identity = event.context.identity
  if (usesDtmf(filters) && !event.context.audit.action) markAudit(event, { action: 'dtmfSearch' })
  if (!user.grants.includes('dtmf') && usesDtmf(filters)) throw createError({ statusCode: 403 })
}
