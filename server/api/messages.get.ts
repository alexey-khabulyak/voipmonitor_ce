import { journalAccess } from '../../shared/access'
import type { MessagePage } from '../../shared/messages'

const countMessages = createMessageCounter()

export default defineEventHandler(async (event):Promise<MessagePage>=>{
  const parsed=messageFilters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid message filters'})
  const access=journalAccess(event.context.identity)
  const filters=allowedMessageFilters(parsed.data,access)
  if(!filters) throw createError({statusCode:403})
  const {scopes,numberMask}=event.context.identity
  if (numberMask && parsed.data.number)
    throw createError({statusCode:403,statusMessage:'Filter unavailable with number masking'})
  try {
    const db=database()
    // Read before the page so an insertion in the gap cannot be missed.
    const revision=getHeader(event,'x-history-baseline')==='1' ? historyDigest(await messageRevision(scopes,access)) : undefined
    const updated=Date.now()
    const query=messageSql(filters,updated,scopes)
    const refresh=getHeader(event,'x-history-refresh')==='1'
    const [total,data]=await Promise.all([countMessages(db,filters,updated,scopes,refresh),query.rows.execute(db)])
    let sensors:MessagePage['sensors']=[]
    const allowed=visibleSensors(scopes)
    try { sensors=(await readRegistry()).sensors.filter(s=>allowed(s.id)).map(({id,name})=>({id,name})) } catch { /* History works offline. */ }
    return {updated,revision,sensors,size:messageSize,total:parsed.data.page===1 ? (data.rows.length<messageSize ? data.rows.length : Math.max(total,messageSize)) : total,rows:data.rows.map(row=>publicMessage(row,numberMask))}
  } catch (e) {
    console.error('SIP history unavailable',(e as {code?:string}).code)
    throw createError({statusCode:503,statusMessage:'SIP history unavailable'})
  }
})
