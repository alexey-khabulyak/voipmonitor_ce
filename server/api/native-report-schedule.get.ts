import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportSchedule } from '../utils/native-report-schedule'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportSchedule(database(),event.context.identity,query.data.id)
})
