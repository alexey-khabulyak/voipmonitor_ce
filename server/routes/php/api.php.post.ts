import { merge as mergeCaptures } from '../../../ops/media/capture.ts'
import { makeZip } from 'client-zip'
import { sql } from 'kysely'
import { ipNumber } from '../../../shared/ipRanges'
import { isIPv4 } from 'node:net'
import { codecName } from '../../../shared/cdr'

export default webEndpoint(async event=>{
  const config=useRuntimeConfig(event)
  if (event.path!=='/php/api.php' || getHeader(event,'sec-fetch-site')==='cross-site') throw createError({statusCode:403})
  setResponseHeaders(event,{'cache-control':'private, no-store','x-content-type-options':'nosniff'})
  beginAudit(event,'/api/web-api')
  markAudit(event,{action:'webApi'})
  const mime=getHeader(event,'content-type')?.split(';')[0]?.trim().toLowerCase()
  if (mime!=='application/json' && mime!=='application/x-www-form-urlencoded') throw createError({statusCode:415})
  const length=Number(getHeader(event,'content-length'))
  if (!Number.isSafeInteger(length)||length<1||length>16384) throw createError({statusCode:413})
  const parsed=webRequest.safeParse(webApiBody(await readRawBody(event)??'',mime))
  if (!parsed.success) throw createError({statusCode:400})
  const input=parsed.data
  const ip=authClient(event)
  const token=await authResult(()=>identities.webLogin(ip,input.user,input.password,getHeader(event,'user-agent')??''))
  const currentUser=()=>authResult(()=>identities.refresh(token,ip,undefined,true))
  try {
    const user=identities.identify(token,true)
    if (!user || !webAllowed(user,input.task,input.task==='getAudioGraph'?input.params.type:undefined)) throw createError({statusCode:403})
    event.context.identity=user
    if (input.task==='reportSummary') {
      const result=await nativeReportSummary(database(),user,input.params)
      if (!webAllowed(await currentUser(),input.task)) throw createError({statusCode:403})
      if (result.format==='json') return result.body
      setResponseHeaders(event,{
        'content-type':result.contentType,
        'content-disposition':'attachment; filename="cdr-summary.'+result.format+'"',
        'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; sandbox",
      })
      return result.body
    }
    if (input.task==='listActiveCalls') {
      const {sensorId}=input.params
      const sensors=(await readManagerRegistry()).sensors.filter(s=>s.enabled && (sensorId==null||s.id===sensorId))
      if (!sensors.length) throw createError({statusCode:404})
      const snapshot=await collectCalls(sensors,s=>managerText(managerEndpoint(s),'listcalls',AbortSignal.timeout(10000)))
      if (snapshot.failedIds?.length || snapshot.limitedIds?.length) throw createError({statusCode:503})
      const {callId}=input.params
      return [...snapshot.calls.values()].filter(r=>!callId||r.callId===callId).map(r=>({
        sensorId:r.sensorId,callRef:r.id,callId:r.callId,caller:r.caller,called:r.called,duration:r.seconds,
        sipcallerip:isIPv4(r.source)?ipNumber(r.source):null,sipcalledip:isIPv4(r.destination)?ipNumber(r.destination):null,
        lastSIPresponseNum:r.code,
      }))
    }
    if(user.nativeActions?.auditMode && (input.task==='getVoipCalls' || input.task==='listCdrIds'))
      await recordNativeActivity(database(),user,input.task==='getVoipCalls'?{activity:98}:{activity:11,filterData:null})
    const base=database().selectFrom('cdr as c')
    if (input.task==='listCdrIds') return (await base.select('c.ID').orderBy('c.calldate','desc').orderBy('c.ID','desc')
      .limit(input.params.size).offset(input.params.offset).execute()).map(row=>String(row.ID))
    let q=base.leftJoin('cdr_next as n',join=>join.onRef('c.ID','=','n.cdr_ID').onRef('c.calldate','=','n.calldate'))
    const idField=await resolveCallIdField(database())
    const selector=input.params
    const ids='cdrId' in selector && Array.isArray(selector.cdrId) ? selector.cdrId : undefined
    if (ids) q=q.where('c.ID','in',ids.map(id=>sql<string>`cast(${id} as unsigned)`))
    else if ('cdrId' in selector && selector.cdrId) q=q.where('c.ID','=',sql<string>`cast(${selector.cdrId} as unsigned)`)
    const media = input.task==='getVoiceRecording' || input.task==='getFaxContent'
    if ('callId' in selector || 'calldate' in selector || 'startTime' in selector)
      for (const filter of webCallConditions(idField,selector,media)) q=q.where(filter)
    if (input.task==='getVoipCalls') {
      const p=input.params
      if (p.callEnd) q=q.where('c.callend','<=',p.callEnd)
      if (p.id_sensor!=null) q=q.where('c.id_sensor','=',p.id_sensor)
      if (p.onlyConnected) q=q.where('c.connect_duration','>',0)
      if (p.caller) q=q.where(webMatch('c.caller',p.caller))
      if (p.called) q=q.where(webMatch('c.called',p.called))
      if (p.msisdn) q=q.where(eb=>eb.or([webMatch('c.caller',p.msisdn!),webMatch('c.called',p.msisdn!)]))
      const fields=await webHeaderFields(p.customHeaders,user.grants,dynamic=>
        headerCatalog(database(),config.cdrHeaders,dynamic ? process.env.VOIPUI_DYNAMIC_HEADERS : ''))
      const rows=await q.select(['c.ID as cdrId','c.id_sensor','c.calldate','c.callend','c.duration','c.connect_duration',
        'c.caller','c.called','c.sipcallerip','c.sipcalledip','c.lastSIPresponseNum',sql.ref<string|null>(idField).as('callId'),
        sql<number|null>`c.a_payload`.as('codec_a'),sql<number|null>`c.b_payload`.as('codec_b')]).select(fields)
        .orderBy('c.calldate','desc').orderBy('c.ID','desc').limit(p.size).offset(p.offset).execute()
      return rows.map(row=>({...row,cdrId:String(row.cdrId),codec_a:codecName(row.codec_a),codec_b:codecName(row.codec_b)}))
    }
    const merge='cidMerge' in selector && selector.cidMerge
    const rows=await q.select(['c.ID','c.calldate']).orderBy('c.calldate').orderBy('c.ID').limit(11).execute()
    if (!rows[0] || ids?.some(id=>!rows.some(r=>String(r.ID)===id))) throw createError({statusCode:404})
    if (!merge && rows.length!==(ids?.length??1)) throw createError({statusCode:409})
    if (rows.length>10) throw createError({statusCode:413})
    const id=String(rows[0].ID),date=rows[0].calldate
    markAudit(event,{target:id})
    if (input.task==='getAudioGraph') {
      if(user.nativeActions?.auditMode) await recordNativeActivity(database(),user,{activity:105,id})
      const {type,side}=input.params
      const parts:Buffer[]=[]
      let size=0
      await sendCallFile(event,`graph-${type}-${side}`,{id,date},async chunks=>{
        for await (const chunk of chunks) {
          size+=chunk.length
          if (size>12*1024*1024) throw createError({statusCode:413})
          parts.push(chunk)
        }
      })
      if (event.node.res.destroyed) return
      if (!webAllowed(await currentUser(),input.task,type)) throw createError({statusCode:403})
      const png=Buffer.concat(parts,size)
      if (png.length<33 || png.readBigUInt64BE()!==0x89504e470d0a1a0an) throw createError({statusCode:502})
      setResponseHeaders(event,{'content-type':'image/png',
        'content-disposition':`inline; filename="call-${id}-${type}-${side}.png"`})
      return png
    }
    if (input.task==='getShareURL') {
      const options={...input.params,rtp:input.params.rtp && !input.params.sip_history}
      const actor=await currentUser()
      if(!actor || actor.id!==user.id || !webAllowed(actor,input.task) || (options.rtp && actor.nativeActions?.noRtp))
        throw createError({statusCode:403})
      const key={ID:id,calldate:date}
      const {token:secret,password,expires}=issueNativeShare(Number(actor.id.slice(4)),key,options)
      const origin=config.trustedProxy?'https://'+config.siteHost:'http://'+getHeader(event,'host')
      return {url:origin+'/share#'+secret,password,expires}
    }
    const ogg=input.task==='getVoiceRecording' && input.params.ogg
    const connected=input.task==='getVoiceRecording' && input.params.saveaudio_afterconnect==='yes'
    const kind=input.task==='getPCAP' ? 'pcap' : input.task==='getFaxContent' ? 'fax' : ogg ? (connected?'ogg-connected':'ogg') : (connected?'audio-connected':'audio')
    const extension=kind==='pcap'?'.pcap':kind==='fax'?'.pdf':ogg?'.ogg':'.wav'
    markAudit(event,{action:kind==='pcap'?'pcap':kind==='fax'?'fax':'wav'})
    if (ids || rows.length>1 || input.params.zip) {
      // Finish and validate every member before starting the HTTP response.
      // Keep aggregate memory and time bounded, including partial or absent captures.
      const members:{name:string,input:Buffer}[]=[]
      const deadline=Date.now()+100000
      const batch=webFileBatch(deadline)
      for (const row of rows) {
        if (Date.now()>=deadline) throw createError({statusCode:504})
        if (!webAllowed(await currentUser(),input.task)) throw createError({statusCode:403})
        if (event.node.res.destroyed) return
        const inputFile=await batch.collect(String(row.ID),accept=>
          sendCallFile(event,kind,{id:String(row.ID),date:row.calldate},accept))
        if(inputFile) members.push({name:'call-'+row.ID+'-'+row.calldate.replace(/\D/g,'')+extension,input:inputFile})
      }
      if (!webAllowed(await currentUser(),input.task)) throw createError({statusCode:403})
      if(batch.missing.length) setResponseHeader(event,'X-CDR-Missing',batch.missing.join(','))
      if(!members.length || (merge && batch.skipped())) throw createError({statusCode:404})
      const total=members.reduce((sum,member)=>sum+member.input.length,0)
      if (kind==='pcap' && merge && members.length>1) {
        const merged=Buffer.allocUnsafe(total-24*(members.length-1))
        let pos=0
        for (const packet of mergeCaptures(members.map(m=>({data:[m.input],sip:false})))) {
          pos+=packet.copy(merged,pos)
        }
        if (pos!==merged.length) throw createError({statusCode:422})
        const name='call-'+id+'-merged.pcap'
        if (!input.params.zip) {
          setResponseHeaders(event,{'content-type':'application/vnd.tcpdump.pcap','content-disposition':'attachment; filename="'+name+'"'})
          return merged
        }
        members.splice(0,members.length,{name,input:merged})
      }
      setResponseHeaders(event,{'content-type':'application/zip','content-disposition':'attachment; filename="calls.zip"'})
      return sendStream(event,makeZip(members))
    }
    return await sendCallFile(event,kind,{id,date})
  } finally { identities.logout(token) }
})
