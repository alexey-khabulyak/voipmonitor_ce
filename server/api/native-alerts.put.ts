import { isError } from 'h3'
import { alertCommand } from '../../shared/nativeAlerts'
import { changeNativeAlert } from '../utils/native-alerts'
import { markAudit } from '../utils/audit-http'

export default defineEventHandler(async event=>{
  const parsed=alertCommand.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400,statusMessage:'Invalid alert command'})
  const cmd=parsed.data
  if(cmd.action!=='create') markAudit(event,{target:String(cmd.id),action:cmd.action==='purge'?'purgeAlerts':'alerts'})
  try {
    const result=await changeNativeAlert(database(),event.context.identity,cmd)
    if(cmd.action==='create') markAudit(event,{target:String(result.id)})
    return result
  } catch(error) {
    if(isError(error) && [403,409].includes(error.statusCode)) throw error
    throw createError({statusCode:503,statusMessage:'Alerts unavailable'})
  }
})
