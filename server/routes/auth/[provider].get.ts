import { oidcCookie } from '../../utils/native-oidc'

export default defineEventHandler(async event => {
  setResponseHeaders(event,{'cache-control':'private, no-store','referrer-policy':'no-referrer'})
  const oidc=authOidc(event)
  const provider=getRouterParam(event,'provider')
  if (!oidc || !provider || !oidc.providers.some(name=>name===provider)) throw createError({statusCode:404})
  try {
    const ip=authClient(event)
    const user=await oidc.finish(provider,ip,getCookie(event,oidcCookie),event.path)
    deleteCookie(event,oidcCookie,{secure:true,httpOnly:true,path:'/',sameSite:'lax'})
    await completeSignIn(event,await identities.signInExternal(ip,user,getHeader(event,'user-agent')??''))
  } catch {
    // Never return the provider response, authorization code or tokens.
    return sendRedirect(event,'/?signin=failed',303)
  }
  return sendRedirect(event,'/',303)
})
