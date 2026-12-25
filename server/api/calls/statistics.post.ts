import { z } from 'zod'
import { dimensions, isGroupDimension } from '../../../shared/cdrSummary'
import { instant, subscriber, sipClassFilter } from '../../../shared/cdrTemplates'

const schema = z.strictObject({
  dimension: z.enum(dimensions), from: instant, to: instant,
  number: subscriber.default(''), sip: sipClassFilter.default('all'),
}).refine(v => v.from < v.to && Date.parse(v.to) - Date.parse(v.from) <= 31 * 86400000)

export default defineEventHandler(async event => {
  const parsed = schema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid report filters' })
  const { dimension, ...filters } = parsed.data
  checkCdrMask(event, filters)
  const actor=event.context.identity
  if (isGroupDimension(dimension) && (!actor.grants.includes('directories') || actor.numberMask || actor.nativeActions?.simpleCdr))
    throw createError({statusCode:403})
  const directories = isGroupDimension(dimension) ? await resolveNativeGroups(database(),[],undefined,false,true) : undefined
  const query = callFilters.parse(filters)
  const calls = filteredCalls(database(), query, Date.now(), undefined, event.context.identity.scopes)
  const data = await analyticsSnapshot(event.node.res, snapshot =>
    cdrStatistics(snapshot.stream(statisticsQuery(calls, dimension, directories)), dimension)).catch(error => { throw analyticsFailure(error, 'CDR statistics failed', 'CDR statistics unavailable') })
  if (!data) throw createError({ statusCode: 413, statusMessage: 'Narrow the report filters' })
  return { ...data, dimension, filters }
})
