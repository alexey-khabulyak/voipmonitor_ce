import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportAccess } from '../utils/native-report-access'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportAccess(database(),event.context.identity,query.data.id)
})
