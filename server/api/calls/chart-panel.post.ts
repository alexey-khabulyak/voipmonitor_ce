import { z } from 'zod'
import { templateGroups } from '../../../shared/cdrTemplates'
import { chartStep, chartZone } from '../../../shared/cdrCharts'

const schema = z.strictObject({
  zone: chartZone.optional(),
  filters: z.record(z.string(), z.union([z.number(), z.string()])),
  groups: templateGroups.optional(),
  updated: z.int().min(0).max(253402300798000),
}).refine(v => !v.groups || !['hours', 'from', 'to'].some(key => key in v.filters))

export default defineEventHandler(async event => {
  const request = schema.safeParse(await readBody(event))
  if (!request.success) throw createError({ statusCode: 400 })
  const { filters, groups, updated } = request.data
  checkDtmf(event, filters, groups)
  const query = await journalFilters(event, filters, groups)
  const periods = groups ?? [query]
  const now = Math.floor(updated / 1000) * 1000
  const from = Math.min(...periods.map(p => p.from ? Date.parse(p.from) : now - p.hours! * 3600000))
  const to = Math.max(...periods.map(p => p.to ? Date.parse(p.to) : now + 1000))
  if (to - from > 31 * 86400000) throw createError({ statusCode: 413 })
  const step = chartScale(from, to, chartStep(new Date(from).toISOString(), new Date(to).toISOString(), 0), request.data.zone)
  const calls = filteredCalls(database(), query, updated, groups, event.context.identity.scopes)
  const traffic = await withRead(event.node.res, options => timelineQuery(calls, from, step, query.timeField).execute(options))
  return timelinePoints(from, to, step, traffic, [])
})
