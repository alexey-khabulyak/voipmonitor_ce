import { canReadMessageFile } from '../../../shared/access'
import { z } from 'zod'

export default defineEventHandler(async event=>{
  const parsed=messageKey.extend({format:z.enum(['headers','pcap'])}).safeParse(getQuery(event))
  if (!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid SIP key'})
  const key=parsed.data
  if(!canReadMessageFile(event.context.identity,key.method)) throw createError({statusCode:403})
  const scopes=event.context.identity.scopes
  const record=(await storedMessage(key,scopes).execute(database())).rows[0]
  if (!record) {
    if (scopes?.length) markAudit(event,{outsideScope:true})
    throw createError({statusCode:404})
  }
  const stem=messageStem(record)
  if (!stem) throw createError({statusCode:410})
  const sensor=await archiveSensor(record.sensorId)
  if (!sensor) throw createError({statusCode:503})
  return withSensorExport(event,async (folder,signal)=>{
    const data=await sensorSipFile(managerEndpoint(sensor),{date:record.time,stem},'SIP',folder,signal)
    const packets=matchMessageFile(data,record,!!scopes?.length)
    if (!packets) throw createError({statusCode:422,statusMessage:'Unverified SIP capture'})
    if (!identities.identify(sessionToken(event))?.grants.includes('messages')) throw createError({statusCode:401})
    if (key.format==='headers') return { packets }
    setResponseHeaders(event,{
      'content-type':'application/vnd.tcpdump.pcap',
      'content-disposition':'attachment; filename="sip-'+key.method+'-'+key.id+'.pcap"'
    })
    return data
  })
})
