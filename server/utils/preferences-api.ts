import type { H3Event } from 'h3'
import { preferenceKeys, type Preferences } from '../../shared/preferences'
import type { Identity } from '../../shared/access'

export async function accountPreferences(event:H3Event) {
  const user:Identity=event.context.identity
  if(!user?.id || user.pending) throw createError({statusCode:403})
  const account=user.id, masked=!!user.numberMask
  let change
  if(event.method==='PUT') {
    const length=Number(getHeader(event,'content-length'))
    if(!Number.isSafeInteger(length)||length<1||length>8192||getHeader(event,'transfer-encoding'))
      throw createError({statusCode:413})
    const parsed=preferenceUpdate.safeParse(await readBody(event))
    if(!parsed.success) throw createError({statusCode:400})
    const update=parsed.data
    if(update.account!==account || update.masked!==masked || !preferenceScope(user,update.key))
      throw createError({statusCode:403})
    if(preferenceValue(user,update.key,update.value)!==update.value) throw createError({statusCode:400})
    change=update
  }
  try {
    return await nativePreferences(database(),user,change)
  } catch(error) {
    const failure=error as {statusCode?:number,code?:string}
    if(failure.statusCode===409 || failure.statusCode===403) throw error
    if(failure.code==='ER_LOCK_DEADLOCK') throw createError({statusCode:409})
    throw createError({statusCode:503,statusMessage:'Preferences unavailable'})
  }
}
