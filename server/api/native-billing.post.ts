import { isError } from 'h3'
import { billingCommand } from '../../shared/nativeBilling'
import { changeBilling } from '../utils/native-billing'
import { nativeRegistry } from '../utils/native-sensors'
import { refreshManagers } from '../utils/header-managers'
import { reloadBilling } from '../utils/manager'

export default defineEventHandler(async event=>{
  if(getRequestHeader(event,'content-type')?.split(';')[0]?.trim()!=='application/json') throw createError({statusCode:415})
  if(Number(getRequestHeader(event,'content-length'))>65536) throw createError({statusCode:413})
  const parsed=billingCommand.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400})
  const cmd=parsed.data
  markAudit(event,{action:'billing',target:'kind' in cmd?cmd.kind+'/'+(cmd.id||'new'):cmd.action})
  try {
    await changeBilling(database(),event.context.identity,cmd)
    if(cmd.action==='reload') {
      const registry=await nativeRegistry(database())
      if(registry.native.skipped) throw createError({statusCode:409})
      await refreshManagers(registry.sensors.filter(s=>s.enabled).map(managerEndpoint),reloadBilling)
    }
    return {ok:true}
  } catch(e) {
    if(isError(e)) throw e
    throw createError({statusCode:503,statusMessage:'Billing operation unavailable'})
  }
})
