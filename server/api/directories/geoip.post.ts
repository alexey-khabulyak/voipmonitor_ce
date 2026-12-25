import { geoLookup, geoQuery } from '../../../shared/geoLookup'

export default defineEventHandler(async event => {
  const request = geoQuery.safeParse(await readBody(event))
  if (!request.success) throw createError({ statusCode: 400, statusMessage: 'Invalid IPv4 endpoints' })
  const reader = await geoReader()
  return geoLookup(request.data, (await visibleAliases(database(),event.context.identity)).rows,
    ip => geoPlace(reader, ip), reader?.metadata.buildEpoch.toISOString().slice(0, 10) ?? null)
})
