import { reportAccessQuery } from '../../shared/nativeReports'
import { inspectReport } from '../utils/native-report-run'

export default defineEventHandler(event=>{
  const query=reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  setResponseHeader(event,'Cache-Control','private, no-store')
  return inspectReport(database(),event.context.identity,query.data.id)
})
