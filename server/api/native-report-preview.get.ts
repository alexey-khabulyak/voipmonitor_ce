import { reportAccessQuery } from '../../shared/nativeReports'
import { nativeReportPreview } from '../utils/native-report-preview'

export default defineEventHandler(event=>{
  const query=reportAccessQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400,statusMessage:'Invalid report ID'})
  setResponseHeader(event,'Cache-Control','private, no-store')
  return nativeReportPreview(database(),event.context.identity,query.data.id)
})
