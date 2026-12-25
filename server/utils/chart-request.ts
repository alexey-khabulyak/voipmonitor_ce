import type { H3Event } from 'h3'
import type { TemplateGroup } from '../../shared/cdrTemplates'
import { cdrChartRequest, chartStep, groupKey, journalSelection } from '../../shared/cdrCharts'

export async function queryCdrChart(event:H3Event, input:unknown) {
  const request = cdrChartRequest.safeParse(input)
  if (!request.success) throw createError({ statusCode: 400, statusMessage: 'Invalid chart filters' })
  const { step: requested, zone, overlap, comparisons = [], ...filters } = request.data
  checkDtmf(event, filters.advanced)
  const base = await journalFilters(event, journalSelection(filters))
  for (const pair of comparisons) checkCdrMask(event, pair)
  const start = Date.parse(filters.from), end = Date.parse(filters.to)
  const step = chartScale(start, end, chartStep(filters.from, filters.to, requested), zone)
  const { grants, scopes, nativeActions } = event.context.identity
  const query = !comparisons.length ? base : { ...base, directories: await seriesGroups(database(),base,comparisons) }
  if(nativeActions?.simpleCdr && query.directories) throw createError({statusCode:403})
  if (comparisons.some(pair => pair.headerRule)) {
    query.headers = await resolveHeaderColumns([base, ...comparisons], grants,
      dynamic => headerCatalog(database(), useRuntimeConfig(event).cdrHeaders,
        dynamic ? process.env.VOIPUI_DYNAMIC_HEADERS : ''))
  }
  const data = await analyticsSnapshot(event.node.res, async snapshot => {
    const db = database()
    async function addConcurrency(points: { minimum: number, average: number, peak: number, immediate: number | null }[], groups?: TemplateGroup[]) {
      if (!overlap) return true
      const source = filteredCalls(db, query, end, groups, scopes, 'overlap')
        .where('cdr.connect_duration', '>', 0)
        .where(eb => eb.or([eb('cdr.lastSIPresponseNum', 'is', null), eb('cdr.lastSIPresponseNum', '!=', 487)]))
        .select(['cdr.calldate', 'cdr.callend', 'cdr.connect_duration'])
      const load = await concurrentReport(start, end, step, snapshot.stream(concurrentEvents(db, source, start, end)))
      if (!load) return false
      load.points.forEach(({ minimum, average, peak, immediate }, i) => Object.assign(points[i]!, { minimum, average, peak, immediate }))
      return true
    }
    const calls = filteredCalls(db, query, end, undefined, scopes)
    const traffic = await snapshot.all(timelineQuery(calls, start, step))
    const sip = await snapshot.all(chartSipResponses(calls, start, step))
    const streams = snapshot.stream(chartStreams(calls, start, step))
    const result = await chartReport(start, end, step, traffic, streams, sip)
    if (!result || !await addConcurrency(result.points)) return null
    attachCodecs(result.points, await snapshot.all(chartCodecs(calls, start, step)))
    const series: Record<string, ReturnType<typeof comparisonPoints>> = {}
    for (const pair of comparisons) {
      // One journal branch intersects the per-series groups with the common filters,
      // even when both sets restrict the same side.
      const groups: TemplateGroup[] = [
        { ...pair, from: filters.from, to: filters.to, number: '', sip: 'all' },
      ]
      const subset = filteredCalls(db, query, end, groups, scopes)
      const counts = await snapshot.all(timelineQuery(subset, start, step))
      const codes = await snapshot.all(chartSipResponses(subset, start, step))
      const totals = await snapshot.all(seriesStreams(subset, start, step))
      const points = comparisonPoints(start, end, step, counts, codes, totals)
      if (!await addConcurrency(points, groups)) return null
      attachCodecs(points, await snapshot.all(chartCodecs(subset, start, step)))
      series[groupKey(pair)] = points
    }
    return { ...result, series, filters, overlap: !!overlap }
  }).catch(error => { throw analyticsFailure(error, 'CDR charts failed', 'CDR charts unavailable') })
  if (!data) throw createError({ statusCode: 413, statusMessage: 'Narrow the chart filters' })
  return data
}
