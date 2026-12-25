import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportDelete } from '../utils/native-report-delete'

export default defineEventHandler(event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  return nativeReportDelete(database(),event.context.identity,query.data.id)
})
