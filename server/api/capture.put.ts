import { stockChange } from '../../shared/nativeCapture'
import { markAudit } from '../utils/audit-http'

export default defineEventHandler(async event => {
  const body=await readBody(event)
  const input=stockChange.safeParse(body)
  if(!input.success) throw createError({statusCode:400})
  const action=input.data
  markAudit(event,{object:'capture',action:action.action==='reload'?'rulesReload':'rulesApply',
    target:action.action==='reload'?'all':(action.action==='save'?action.data.kind:action.kind)+'/'+(action.id??'new')})
  return nativeCapture(database(),event.context.identity,action)
})
