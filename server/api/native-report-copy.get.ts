import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportCopy } from '../utils/native-report-copy'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportCopy(database(),event.context.identity,query.data.id)
})
