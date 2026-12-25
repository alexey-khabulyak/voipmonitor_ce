import { chartZone } from '../../../shared/cdrCharts'
import { reportFilters } from '../../../shared/reports'

export default defineEventHandler(async event => {
  const parsed = reportFilters.safeExtend({zone:chartZone.optional()}).safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report filters' })
  const { zone, ...filters } = parsed.data
  checkCdrMask(event, filters)
  const rows = await collectReportRows(database(), filters, event.context.identity.scopes, undefined, event.node.res, zone).catch(error => { throw analyticsFailure(error, 'Report query failed', 'Report unavailable') })
  const report = reportData(filters, rows)
  if (!report) throw createError({ statusCode: 413, statusMessage: 'Narrow report filters' })
  return report
})
