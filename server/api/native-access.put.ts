import { nativeUpdate } from '../../shared/nativeAccess'
import { nativeDirectory } from '../utils/native-access'
import { markAudit } from '../utils/audit-http'

export default defineEventHandler(async event=>{
  const input=nativeUpdate.safeParse(await readBody(event))
  if(!input.success) throw createError({statusCode:400})
  const { kind,id }=input.data
  const deleting='action' in input.data && input.data.action==='delete'
  const action=deleting ? kind==='user'?'userDelete':'groupDelete' :
    'action' in input.data && input.data.action==='prepareDelete'?'directory':kind==='user' ? id?'userEdit':'userAdd' : id?'groupEdit':'groupAdd'
  markAudit(event,{action,object:kind,target:id?String(id):undefined})
  const { directory,changedId }=await nativeDirectory(database(),event.context.identity,authClient(event),input.data,getHeader(event,'user-agent')??'')
  markAudit(event,{target:changedId})
  return directory
})
