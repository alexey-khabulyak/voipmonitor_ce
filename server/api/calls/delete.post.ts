import { z } from 'zod'
import { templateGroups } from '../../../shared/cdrTemplates'
import { maxSelectedCalls } from '../../../shared/cdr'

const request=z.union([
  z.strictObject({preview:z.literal(true),filters:z.record(z.string(),z.union([z.number(),z.string()])),groups:templateGroups.optional()}),
  z.strictObject({confirm:z.literal('delete-cdr-only'),keys:selectedKeys}),
])

export default defineEventHandler(async event=>{
  if(!event.context.identity.id || !await canDeleteCdr()) throw createError({statusCode:403})
  const parsed=request.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400})
  const input=parsed.data
  if('preview' in input) {
    const {filters,groups}=input
    if(groups && ['hours','from','to'].some(k=>k in filters)) throw createError({statusCode:400})
    checkDtmf(event,filters,groups)
    const query=await journalFilters(event,filters,groups)
    const keys=await filteredCalls(database(),query,Date.now(),groups)
      .select(['cdr.ID','cdr.calldate']).limit(maxSelectedCalls+1).execute()
    if(keys.length>maxSelectedCalls) throw createError({statusCode:413})
    return {keys}
  }
  markAudit(event,{action:'deleteCdr',target:deletedTarget(input.keys)})
  const pool=mysqlPool().promise()
  try {
    const conn=await pool.getConnection()
    try {
      if(!await removeCdr(conn,input.keys)) throw createError({statusCode:409})
      clearJournalTotals()
      return {deleted:input.keys.length}
    } finally { conn.release() }
  } finally { await pool.end() }
})
