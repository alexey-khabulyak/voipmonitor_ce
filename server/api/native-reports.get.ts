import { isError } from 'h3'
import { nativeReportRequest } from '../../shared/nativeReports'
import { nativeReportPage } from '../utils/native-reports'

export default defineEventHandler(async event => {
  const request = nativeReportRequest.safeParse(getQuery(event))
  if (!request.success) throw createError({statusCode:400,statusMessage:'Invalid report list'})
  try { return await nativeReportPage(database(),event.context.identity,request.data) }
  catch (error) {
    if (isError(error) && error.statusCode === 403) throw error
    throw createError({statusCode:503,statusMessage:'Reports unavailable'})
  }
})
