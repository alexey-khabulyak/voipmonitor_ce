import { z } from 'zod'
import { sql, type SqlBool } from 'kysely'
import { selectedKeys } from '../../utils/call-key'
import { visibilityCondition } from '../../utils/visibility'

const schema=z.strictObject({kind:z.enum(['audio','pcap']),keys:selectedKeys})
export default defineEventHandler(async event=>{
  const user=event.context.identity
  if(user.provider!=='voipmonitor' || !user.nativeActions?.auditMode) throw createError({statusCode:403})
  const size=Number(getHeader(event,'content-length'))
  if(!Number.isSafeInteger(size) || size<=0 || size>512*1024 || getHeader(event,'transfer-encoding'))
    throw createError({statusCode:413})
  const parsed=schema.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400})
  const {kind,keys}=parsed.data
  if(!user.grants.includes(kind==='audio'?'wav':'pcap')) throw createError({statusCode:403})
  const ids=keys.map(k=>k.ID)
  if(new Set(ids).size!==keys.length) throw createError({statusCode:400})
  const db=database()
  const found=await db.selectFrom('cdr').select('ID').where(visibilityCondition(user.scopes))
    .where(sql<SqlBool>`(cdr.ID,cdr.calldate) in (${sql.join(keys.map(
      key=>sql`(cast(${key.ID} as unsigned),${key.calldate})`
    ))})`).limit(keys.length).execute()
  if(new Set(found.map(r=>String(r.ID))).size!==keys.length) throw createError({statusCode:404})
  await recordNativeActivity(db,user,{activity:5,ids,format:kind==='audio'?'wav':'pcap',reason:getHeader(event,'x-audit-reason')})
  return {ticket:issueAuditBatch(sessionToken(event),kind==='audio'?1:2,keys)}
})
