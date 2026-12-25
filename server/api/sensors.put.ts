export default defineEventHandler(async event => {
  const parsed = nativeRegistrySchema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid sensor list' })
  const actor=event.context.identity
  if(!nativeAdministrator(actor) || !actor.grants.includes('sensors')) throw createError({statusCode:403})
  await nativeRegistry(database(),parsed.data)
  return {saved:true}
})
