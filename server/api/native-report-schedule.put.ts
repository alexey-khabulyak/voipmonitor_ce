import { reportAccessQuery } from '../../shared/nativeReports'
import { scheduleChange } from '../../shared/nativeReportSchedule'
import { nativeReportSchedule } from '../utils/native-report-schedule'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = scheduleChange.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report schedule'})
  return nativeReportSchedule(database(),event.context.identity,query.data.id,change.data)
})
