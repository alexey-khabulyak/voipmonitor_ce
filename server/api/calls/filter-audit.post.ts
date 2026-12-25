import { auditFilterRequest, nativeFilterData } from '../../../shared/nativeAuditFilter'
import { recordNativeActivity } from '../../utils/native-audit-write'

export default defineEventHandler(async event=>{
  const user=event.context.identity
  if(user.provider!=='voipmonitor' || !user.nativeActions?.auditMode) throw createError({statusCode:403})
  const size=Number(getHeader(event,'content-length'))
  if(!Number.isSafeInteger(size) || size<=0 || size>16384 || getHeader(event,'transfer-encoding'))
    throw createError({statusCode:413})
  const parsed=auditFilterRequest.safeParse(await readBody(event))
  if(!parsed.success) throw createError({statusCode:400})
  const {filters,reason}=parsed.data
  await recordNativeActivity(database(),user,{activity:11,reason,filterData:user.numberMask ? null : nativeFilterData(filters)})
  return {ok:true}
})
