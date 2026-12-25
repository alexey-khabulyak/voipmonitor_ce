import { reportAccessQuery } from '../../shared/nativeReports'
import { outputChange } from '../../shared/nativeReportOutput'
import { nativeReportOutput } from '../utils/native-report-output'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = outputChange.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report output'})
  return nativeReportOutput(database(),event.context.identity,query.data.id,change.data)
})
