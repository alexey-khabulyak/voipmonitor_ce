import { isError } from 'h3'
import { nativeTicketChange } from '../../shared/nativeTickets'
import { writeNativeTicket } from '../utils/native-tickets'

export default defineEventHandler(async event=>{
  if(getRequestHeader(event,'content-type')?.split(';')[0]?.trim()!=='application/json') throw createError({statusCode:415})
  checkAttachmentRequest(event)
  const parsed=nativeTicketChange.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid ticket change'})
  const change=parsed.data
  if('id' in change) markAudit(event,{target:String(change.id)})
  try {
    const id=await writeNativeTicket(database(),event.context.identity,change)
    markAudit(event,{target:String(id)})
    return {id}
  } catch(e) {
    if(isError(e) && [400,403,404,409].includes(e.statusCode)) throw e
    throw createError({statusCode:503,statusMessage:'Tracker unavailable'})
  }
})
