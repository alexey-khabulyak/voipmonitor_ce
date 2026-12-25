export default webEndpoint(async event=>{
  webSessionRequest(event)
  const query=getQuery(event)
  if ('pass' in query || 'password' in query || 'user' in query) throw createError({statusCode:400})
  const length=Number(getHeader(event,'content-length')??0)
  if (!Number.isSafeInteger(length)||length<0||length>16384||event.path.length>16384||getHeader(event,'transfer-encoding'))
    throw createError({statusCode:413})
  let body:unknown={}
  if (length) {
    const type=getHeader(event,'content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type==='application/json') body=await readBody(event)
    else if (type==='application/x-www-form-urlencoded') body=webForm(await readRawBody(event)??'')
    else throw createError({statusCode:415})
  }
  if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>Object.hasOwn(query,k)))
    throw createError({statusCode:400})
  const parsed=webCdrRequest.safeParse({...query,...body})
  if (!parsed.success) throw createError({statusCode:400})
  const p=parsed.data
  if (p.module==='bypass_login') {
    markAudit(event,{action:'login'})
    const token=await authResult(()=>identities.webLogin(authClient(event),p.user,p.pass,getHeader(event,'user-agent')??''))
    const user=identities.identify(token,true)
    event.context.identity=user
    if (!user || (!webAllowed(user,'getVoipCalls') && !(webAllowed(user,'getPCAP')))) {
      identities.logout(token)
      throw createError({statusCode:403})
    }
    const name=webCookieName()
    identities.logout(getCookie(event,name)??'')
    sessionCookie(event,token,name)
    return {SID:token,cookie_name:name,success:true}
  }
  const actor=await webSessionUser(event,'getVoipCalls')
  if(actor.nativeActions?.auditMode) await recordNativeActivity(database(),actor,{activity:11,filterData:null})
  const {total,rows}=webCdrSelection(database(),p,await resolveCallIdField(database()))
  const count=Number((await total.executeTakeFirstOrThrow()).total)
  const result=p.suppress_results || !count?[]:await rows.execute()
  await webSessionUser(event,'getVoipCalls')
  if(p.suppress_results) return {success:true,total:count,rows:[]}
  const rowsLegacy=result.map(({ID,calldate,callend,caller,called,caller_domain,called_domain,id_sensor,sipcallerip,
    sipcalledip,duration,connect_duration,lastSIPresponseNum,payload,callId})=>({ID,calldate,callend,caller,called,
    caller_domain,called_domain,id_sensor,sipcallerip,sipcalledip,duration,connect_duration,lastSIPresponseNum,payload,callId}))
  return {success:true,total:count,rows:rowsLegacy,deferTotal:false,results:result.map(webCdrResult)}
})
