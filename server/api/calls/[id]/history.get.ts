export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const parsed = historyOptions.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid history options' })
  const { scopes } = event.context.identity
  return subscriberHistory(database(), await readLeg(id, date, scopes), parsed.data, scopes)
})
