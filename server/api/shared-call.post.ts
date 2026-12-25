import { z } from 'zod'
import { sql } from 'kysely'
import type { SipFlow } from '../../shared/sipFlow'
const credentials=z.strictObject({ token:z.string().regex(/^(?:cdr1\.[\w-]{80,512})$/),password:z.string().regex(/^[\w-]{24}$/) })
export default defineEventHandler(async event=>{
  markAudit(event,{action:'share',object:'calls'})
  const input=credentials.safeParse(await readBody(event))
  if (!input.success) throw createError({statusCode:404})
  async function check() {
    const row=openNativeShare(input.data!.token,input.data!.password)
    if(!row || !await database().transaction().setIsolationLevel('repeatable read').execute(trx=>nativeShareAuthor(trx,row.uid,row.rtp)))
      throw createError({statusCode:404})
    return row
  }
  const key=await check()
  markAudit(event,{target:key.id})
  const leg=await readLeg(key.id,key.date)
  const flow=await sendCallFile(event,'sip',key) as SipFlow | undefined
  if (!flow) throw createError({statusCode:404})
  const streams=key.rtp ? await database().selectFrom('cdr_rtp as r')
    .where('r.cdr_ID','=',sql<string>`cast(${key.id} as unsigned)`).where('r.calldate','=',key.date)
    .where('r.received','>',0).select(['r.payload','r.received','r.loss','r.avgjitter_mult10',rtpDirection.as('direction')])
    .orderBy('r.received','desc').limit(128).execute() : []
  await check()
  return { date:leg.calldate, ...sharedFlow(flow,key.anonIps),streams }
})
