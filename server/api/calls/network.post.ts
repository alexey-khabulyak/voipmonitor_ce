import { networkFilters } from '../../../shared/networkMap'

export default defineEventHandler(async event => {
  const parsed = networkFilters.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid network filters' })
  const { ports, ...filters } = parsed.data
  checkCdrMask(event, filters)
  const query = callFilters.parse(filters)
  const aliases = await visibleAliases(database(),event.context.identity)
  const reader = await geoReader()
  const result = await analyticsSnapshot(event.node.res, async snapshot => {
    const calls = filteredCalls(database(), query, Date.parse(filters.to), undefined, event.context.identity.scopes)
    const sip = await snapshot.all(networkSip(calls, ports))
    return networkMapData(parsed.data, sip, snapshot.stream(networkRtp(calls, ports)), aliases.rows,
      ip => geoPlace(reader, ip), reader?.metadata.buildEpoch.toISOString().slice(0, 10) ?? null)
  }).catch(error => { throw analyticsFailure(error, 'Network map query failed', 'Network map unavailable') })
  if (!result) throw createError({ statusCode: 413, statusMessage: 'Narrow the network filters' })
  return result
})
