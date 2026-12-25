import { isError } from 'h3'
import { ticketSearch } from '../../shared/nativeTickets'
import { nativeTickets } from '../utils/native-tickets'

export default defineEventHandler(async event=>{
  const parsed=ticketSearch.safeParse(getQuery(event))
  if(!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid ticket filters'})
  if(parsed.data.id) markAudit(event,{target:String(parsed.data.id)})
  try {return await nativeTickets(database(),event.context.identity,parsed.data)}
  catch(e) {
    if(isError(e) && [403,404].includes(e.statusCode)) throw e
    throw createError({statusCode:503,statusMessage:'Tracker unavailable'})
  }
})
