import { z } from 'zod'
import { recordKey } from '../../utils/call-key'

const params=z.strictObject({id:recordKey.shape.ID,action:z.enum(['brief_data','brief','getMSC'])})
export default webEndpoint(async event=>{
  webSessionRequest(event)
  await webSessionUser(event,'sip')
  const p=params.safeParse(getQuery(event))
  if (!p.success) throw createError({statusCode:400})
  markAudit(event,{action:'sip'})
  const key=await webCallKey(event,p.data.id)
  const flow=await sendCallFile(event,'sip',key)
  if (!flow || !('messages' in flow)) throw createError({statusCode:422})
  await webSessionUser(event,'sip')
  const action=p.data.action
  if (action!=='brief_data') setResponseHeaders(event,{
    'content-type':action==='brief'?'text/html; charset=utf-8':'image/svg+xml; charset=utf-8',
    'content-security-policy':"default-src 'none'; sandbox",
  })
  return webSipHistory(flow,action)
})
