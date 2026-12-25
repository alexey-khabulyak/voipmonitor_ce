import { isError } from 'h3'
import { nativeAuditFilters } from '../../shared/nativeAudit'
import { nativeAuditPage } from '../utils/native-audit'

export default defineEventHandler(async event=>{
  const parsed=nativeAuditFilters.safeParse(getQuery(event))
  if(!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid audit filters'})
  try { return await nativeAuditPage(database(),event.context.identity,parsed.data) }
  catch(error) {
    if(isError(error) && error.statusCode===403) throw error
    throw createError({statusCode:503,statusMessage:'Audit unavailable'})
  }
})
