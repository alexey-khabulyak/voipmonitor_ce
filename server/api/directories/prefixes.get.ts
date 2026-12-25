import { sql } from 'kysely'
import { prefixLimit } from '../../../shared/phonePrefixes'

export default defineEventHandler(async event => {
  const {rows}=await sql<{id:string,prefix:string,domain:string,name:string}>`select cast(id as char) id,
    prefix,coalesce(domain,'') domain,coalesce(name,'') name from customer_prefix
    where prefix is not null order by id limit ${prefixLimit+1}`.execute(database())
  if(rows.length>prefixLimit) throw createError({statusCode:413})
  return {revision:0,rows}
})
