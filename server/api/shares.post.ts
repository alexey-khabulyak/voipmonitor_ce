import { z } from 'zod'
import { recordKey, readLeg } from '../utils/call-key'
const input=z.strictObject({ action:z.literal('create'),key:recordKey,validDays:z.int().min(1).max(365),anonIps:z.boolean(),rtp:z.boolean() })
export default defineEventHandler(async event=>{
  const parsed=input.safeParse(await readBody(event))
  if (!parsed.success) throw createError({statusCode:400})
  const actor=event.context.identity
  if (!mayShare(actor)) throw createError({statusCode:403})
  const value=parsed.data, key=value.key
  markAudit(event,{action:'share',target:key.ID,object:'calls'})
  await readLeg(key.ID,key.calldate)
  if(value.rtp && actor.nativeActions?.noRtp)
    throw createError({statusCode:403})
  const created=issueNativeShare(Number(actor.id.slice(4)),key,value)
  return {created}
})
