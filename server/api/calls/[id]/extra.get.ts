export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  try {
    const { grants,numberMask } = event.context.identity
    const data = await callExtra(database(), id, date, useRuntimeConfig(event).cdrHeaders, numberMask,
      grants.includes('directories') ? process.env.VOIPUI_DYNAMIC_HEADERS : '')
    if (!data) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
    return data
  } catch (error) {
    if (isError(error) && error.statusCode === 404) throw error
    console.error('CDR extra fields failed', (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'Extra fields unavailable' })
  }
})
