import { z } from 'zod'
import { dimensions, isGroupDimension } from '../../../shared/cdrSummary'
import { templateGroups } from '../../../shared/cdrTemplates'

const schema = z.strictObject({
  filters: z.record(z.string(), z.union([z.number(), z.string()])),
  groups: templateGroups.optional(),
  updated: z.int().min(0).max(253402300798000),
  dimension: z.enum(dimensions),
  page: z.int().min(1).max(100000000).default(1),
}).refine(v => !v.groups || !['hours', 'from', 'to'].some(key => key in v.filters))

export default defineEventHandler(async event => {
  const parsed = schema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid CDR summary' })
  const { dimension, page, updated, groups, filters } = parsed.data
  checkDtmf(event, filters, groups)
  const query = await journalFilters(event, filters, groups, false, isGroupDimension(dimension))
  const read = readLifetime(event.node.res)
  try {
    const mode = dimension === 'summarySip' && !event.context.identity.numberMask ? 'sipSummary' : 'aggregate'
    const calls = filteredCalls(database(), query, updated, groups, event.context.identity.scopes, mode)
    return summaryResult(await aggregateCalls(calls, dimension, page, !!event.context.identity.numberMask, query.directories).execute(read.options), dimension)
  } catch (error) {
    if (!read.options.signal.aborted) console.error('CDR summary failed', (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'Summary unavailable' })
  } finally {
    read.close()
  }
})
