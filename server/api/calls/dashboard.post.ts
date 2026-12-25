import { chartZone } from '../../../shared/cdrCharts'
import { dashboardRange } from '../../../shared/dashboard'

export default defineEventHandler(async event => {
  const parsed = dashboardRange.safeExtend({zone:chartZone.optional()}).safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid dashboard period' })
  const { zone, ...range } = parsed.data
  const data = await collectReportRows(database(), range, event.context.identity.scopes, undefined, event.node.res, zone).catch(error => { throw analyticsFailure(error, 'Dashboard query failed', 'Dashboard unavailable') })
  const result = dashboardData(range, data)
  if (!result) throw createError({ statusCode: 413, statusMessage: 'Narrow the dashboard period' })
  return result
})
