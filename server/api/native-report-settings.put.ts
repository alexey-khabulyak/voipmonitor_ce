import { reportAccessQuery, reportSettingsChange } from '../../shared/nativeReports'
import { nativeReportSettings } from '../utils/native-report-settings'

export default defineEventHandler(async event => {
  const query = reportAccessQuery.safeParse(getQuery(event))
  const change = reportSettingsChange.safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400,statusMessage:'Invalid report settings'})
  return nativeReportSettings(database(),event.context.identity,query.data.id,change.data)
})
