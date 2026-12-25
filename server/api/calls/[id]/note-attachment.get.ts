import { attachmentId, attachmentResponse } from '../../../utils/native-attachment'
import { noteAttachment } from '../../../utils/native-notes'

export default defineEventHandler(async event=>{
  const {id,date}=readCallKey(event)
  const note=attachmentId.safeParse(getQuery(event).note)
  if(!note.success) throw createError({statusCode:400})
  const row=await noteAttachment(database(),{ID:id,calldate:date},note.data,event.context.identity.scopes)
    .catch(()=>{throw createError({statusCode:503,statusMessage:'CDR notes unavailable'})})
  return attachmentResponse(event,row)
})
