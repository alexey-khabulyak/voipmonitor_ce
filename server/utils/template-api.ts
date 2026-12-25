import { z } from 'zod'
import type { H3Event } from 'h3'
import { templateBytes, templateListSchema, type TemplateKind } from '../../shared/accountTemplates.ts'

export async function accountTemplates(event:H3Event,kind:TemplateKind) {
  const identity=event.context.identity
  if(!identity?.id || identity.pending) throw createError({statusCode:403})
  const scope={owner:identity.id as string,kind,masked:!!identity.numberMask}
  let change
  if(event.method==='PUT') {
    const length=Number(getHeader(event,'content-length'))
    if(!Number.isSafeInteger(length)||length<1||length>templateBytes||getHeader(event,'transfer-encoding'))
      throw createError({statusCode:413})
    const parsed=z.strictObject({
      account:z.string(), masked:z.boolean(), revision:z.int().nonnegative(),
      items:templateListSchema(kind,scope.masked),
    }).safeParse(await readBody(event))
    if(!parsed.success) throw createError({statusCode:400})
    // A login in another tab must not move this tab's filters to a different account.
    if(parsed.data.account!==scope.owner || parsed.data.masked!==scope.masked) throw createError({statusCode:403})
    const {revision,items}=parsed.data
    change={revision,items}
  }
  try {
    const result=await nativeTemplates(database(),identity,kind,change)
    return {...result,account:scope.owner,masked:scope.masked}
  } catch(error) {
    const failure=error as {statusCode?:number,code?:string}
    if([403,409,413,422].includes(failure?.statusCode??0)) throw error
    if(failure?.code==='ER_LOCK_DEADLOCK') throw createError({statusCode:409})
    throw createError({statusCode:503,statusMessage:'Template storage unavailable'})
  }
}
