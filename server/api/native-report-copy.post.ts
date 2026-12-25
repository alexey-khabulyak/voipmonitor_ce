import { reportAccessQuery, reportCopy } from '../../shared/nativeReports'
import { nativeReportCopy } from '../utils/native-report-copy'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = reportCopy.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report copy'})
  return nativeReportCopy(database(),event.context.identity,query.data.id,change.data)
})
