import { sql } from 'kysely'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const { scopes, numberMask } = event.context.identity
  const idField = numberMask ? undefined : await resolveCallIdField(database())
  const record = await callRows(callSource(database(), scopes), numberMask, undefined, idField)
    .where('cdr.ID', '=', sql<string>`cast(${id} as unsigned)`)
    .where('cdr.calldate', '=', date)
    .executeTakeFirst()
  if (!record) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
  return (await labelCallRows(database(),event.context.identity,[record]))[0]!
})
