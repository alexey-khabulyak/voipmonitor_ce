import { reportAccessQuery } from '../../shared/nativeReports'
import { parameterChange } from '../../shared/nativeReportParameters'
import { nativeReportParameters } from '../utils/native-report-parameters'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = parameterChange.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report parameters'})
  return nativeReportParameters(database(),event.context.identity,query.data.id,change.data)
})
