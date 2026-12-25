import { isError } from 'h3'
import { nativeReportCreate } from '../../shared/nativeReports'
import { createNativeReport } from '../utils/native-reports'

export default defineEventHandler(async event => {
  const report = nativeReportCreate.safeParse(await readBody(event))
  if (!report.success) throw createError({statusCode:400,statusMessage:'Invalid report'})
  try { return await createNativeReport(database(),event.context.identity,report.data) }
  catch (error) {
    if (isError(error) && [403,409].includes(error.statusCode)) throw error
    throw createError({statusCode:503,statusMessage:'Reports unavailable'})
  }
})
