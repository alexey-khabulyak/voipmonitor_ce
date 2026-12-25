export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  try {
    const rows = await dtmfTimes(database(), id, date).execute()
    return { offsets: rows.map(row => row.firsttime) }
  } catch (error) {
    console.error('DTMF query failed', (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'DTMF unavailable' })
  }
})
