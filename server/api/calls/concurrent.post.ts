import { chartRequest, chartStep } from '../../../shared/cdrCharts'

export default defineEventHandler(async event => {
  const request = chartRequest.safeParse(await readBody(event))
  if (!request.success) throw createError({ statusCode: 400, statusMessage: 'Invalid chart filters' })
  const { step: requested, zone, ...filters } = request.data
  checkCdrMask(event, filters)
  const query = concurrentQuery(database(), request.data, event.context.identity.scopes)
  const start = Date.parse(filters.from), end = Date.parse(filters.to)
  const step = chartScale(start, end, chartStep(filters.from, filters.to, requested), zone)
  const result = await analyticsSnapshot(event.node.res, snapshot =>
    concurrentReport(start, end, step, snapshot.stream(concurrentEvents(database(), query, start, end)))).catch(error => { throw analyticsFailure(error, 'Concurrent calls failed', 'Concurrent calls unavailable') })
  if (!result) throw createError({ statusCode: 413, statusMessage: 'Narrow the chart filters' })
  return { ...result, filters }
})
