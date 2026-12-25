import { z } from 'zod'
import { defaultQuery,viewFragment } from '../../shared/cdrLinks'

export default defineEventHandler(event=>{
  const parsed=z.strictObject({cdr_filter:z.string().max(2048)}).safeParse(getQuery(event))
  if (!parsed.success) throw createError({statusCode:400})
  // Accept the documented unquoted key without interpreting JavaScript.
  const text=parsed.data.cdr_filter.replace(/^\s*\{\s*fcallid\s*:/,'{"fcallid":')
  let data:unknown
  try { data=JSON.parse(text) } catch { throw createError({statusCode:400}) }
  const filter=z.strictObject({fcallid:z.string().min(1).max(255).regex(/^[^\p{Cc}]+$/u)}).safeParse(data)
  if (!filter.success) throw createError({statusCode:400})
  setResponseHeaders(event,{'cache-control':'private, no-store','referrer-policy':'no-referrer'})
  return sendRedirect(event,'/calls'+viewFragment({...defaultQuery,callId:filter.data.fcallid},[]),302)
})
