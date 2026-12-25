import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportParameters } from '../utils/native-report-parameters'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportParameters(database(),event.context.identity,query.data.id)
})
