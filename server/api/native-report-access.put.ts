import { reportAccessQuery, reportAccessChange } from '../../shared/nativeReports'
import { nativeReportAccess } from '../utils/native-report-access'

export default defineEventHandler(async event => {
  if (Number(getRequestHeader(event,'content-length'))>196608) throw createError({statusCode:413})
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = reportAccessChange.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report access'})
  return nativeReportAccess(database(),event.context.identity,query.data.id,change.data)
})
