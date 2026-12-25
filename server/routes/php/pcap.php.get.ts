import { z } from 'zod'
import { recordKey } from '../../utils/call-key'

const params=z.strictObject({id:recordKey.shape.ID,disable_rtp:z.enum(['0','1']).optional()})
export default webEndpoint(async event=>{
  webSessionRequest(event)
  await webSessionUser(event,'getPCAP')
  const p=params.safeParse(getQuery(event))
  if (!p.success) throw createError({statusCode:400})
  markAudit(event,{action:'pcap'})
  const key=await webCallKey(event,p.data.id)
  return sendCallFile(event,p.data.disable_rtp==='1'?'pcap-sip':'pcap',key)
})
