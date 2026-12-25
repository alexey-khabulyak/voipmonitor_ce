import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportSettings } from '../utils/native-report-settings'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportSettings(database(),event.context.identity,query.data.id)
})
