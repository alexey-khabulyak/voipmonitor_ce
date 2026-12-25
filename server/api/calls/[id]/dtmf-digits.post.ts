export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const { identity } = event.context
  const rows = await dtmfDigits(database(), id, date, identity.scopes).execute().catch(error => {
    console.error('DTMF query failed', error.code)
    throw createError({ statusCode: 503, statusMessage: 'DTMF unavailable' })
  })
  // A permissions change invalidates the session even during the database read.
  const current = identities.identify(sessionToken(event))
  if (!current?.id || current.id !== identity.id || !current.grants.includes('dtmfDigits'))
    throw createError({ statusCode: 403 })
  return { events: rows.map(dtmfEvent) }
})
