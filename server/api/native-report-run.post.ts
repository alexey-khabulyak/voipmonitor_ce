import { runRequest } from '../../shared/nativeReportRun'
import { runReport } from '../utils/native-report-run'

export default defineEventHandler(async event=>{
  const change=runRequest.safeParse(await readBody(event))
  if (!change.success) throw createError({statusCode:400,statusMessage:'Invalid report action'})
  return runReport(database(),event.context.identity,change.data)
})
