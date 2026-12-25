import { reportAccessQuery, reportDelete } from '../../shared/nativeReports'
import { nativeReportDelete } from '../utils/native-report-delete'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = reportDelete.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report deletion'})
  return nativeReportDelete(database(),event.context.identity,query.data.id,change.data)
})
