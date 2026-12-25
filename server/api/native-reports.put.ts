import { isError } from 'h3'
import { nativeReportRename } from '../../shared/nativeReports'
import { renameNativeReport } from '../utils/native-reports'

export default defineEventHandler(async event => {
  const change = nativeReportRename.safeParse(await readBody(event))
  if (!change.success) throw createError({statusCode:400,statusMessage:'Invalid report description'})
  try { return await renameNativeReport(database(),event.context.identity,change.data) }
  catch (error) {
    if (isError(error) && [403,409].includes(error.statusCode)) throw error
    throw createError({statusCode:503,statusMessage:'Reports unavailable'})
  }
})
