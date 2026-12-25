import { isError } from 'h3'
import { nativeAuditCallsQuery } from '../../shared/nativeAudit'
import { nativeAuditCalls } from '../utils/native-audit'

export default defineEventHandler(async event=>{
  const parsed=nativeAuditCallsQuery.safeParse(getQuery(event))
  if(!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid audit event'})
  try { return await nativeAuditCalls(database(),event.context.identity,parsed.data.id,parsed.data.page,parsed.data.zone) }
  catch(error) {
    if(isError(error) && error.statusCode===403) throw error
    throw createError({statusCode:503,statusMessage:'Audit unavailable'})
  }
})
