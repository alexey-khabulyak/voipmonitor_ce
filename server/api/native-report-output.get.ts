import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportOutput } from '../utils/native-report-output'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportOutput(database(),event.context.identity,query.data.id)
})
