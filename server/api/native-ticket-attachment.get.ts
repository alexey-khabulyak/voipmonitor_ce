import { attachmentId, attachmentResponse } from '../utils/native-attachment'
import { ticketAttachment } from '../utils/native-tickets'

export default defineEventHandler(async event=>{
  const query=getQuery(event)
  const ticket=attachmentId.safeParse(query.ticket),comment=attachmentId.safeParse(query.comment)
  if(!ticket.success || !comment.success) throw createError({statusCode:400})
  const row=await ticketAttachment(database(),event.context.identity,ticket.data,comment.data)
    .catch(()=>{throw createError({statusCode:503,statusMessage:'Tracker unavailable'})})
  return attachmentResponse(event,row)
})
