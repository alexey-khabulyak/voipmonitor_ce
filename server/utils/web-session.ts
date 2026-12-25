import { sql } from 'kysely'
import type { H3Event } from 'h3'
import { webAllowed } from './web-api.ts'

export function webSessionRequest(event:H3Event) {
  if (getHeader(event,'sec-fetch-site')==='cross-site') throw createError({statusCode:403})
  setResponseHeaders(event,{'cache-control':'private, no-store','cross-origin-resource-policy':'same-origin',
    'x-content-type-options':'nosniff','referrer-policy':'no-referrer'})
  beginAudit(event,'/api/web-api')
  markAudit(event,{action:'webApi'})
}
export function webCookieName() {
  return authCookie()+'-api'
}
export async function webSessionUser(event:H3Event,task:'getVoipCalls'|'getPCAP'|'sip') {
  const token=getCookie(event,webCookieName())??''
  const ip=authClient(event)
  const actor=await authResult(()=>identities.refresh(token,ip,undefined,true))
  if (!actor?.id || actor.pending) throw createError({statusCode:401})
  event.context.identity=actor
  if(!webAllowed(actor,task))
    throw createError({statusCode:403})
  identities.activity(token,ip)
  return actor
}

export async function webCallKey(event:H3Event,id:string) {
  const match=await database().selectFrom('cdr').select('calldate')
    .where('ID','=',sql<string>`cast(${id} as unsigned)`).limit(2).execute()
  if (!match.length) throw createError({statusCode:404})
  if (match.length!==1) throw createError({statusCode:409})
  markAudit(event,{target:id})
  return {id,date:match[0]!.calldate}
}
