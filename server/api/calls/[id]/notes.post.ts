export default defineEventHandler(async event => {
  if (getRequestHeader(event, 'content-type')?.split(';')[0]?.trim() !== 'application/json') {
    throw createError({ statusCode: 415 })
  }
  checkAttachmentRequest(event,1048576)
  const parsed = noteChange.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid note' })
  return legNotes(event, parsed.data)
})
