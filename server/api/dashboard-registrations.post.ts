import { chartZone } from '../../shared/cdrCharts'
import { dashboardRange } from '../../shared/dashboard'

export default defineEventHandler(async event => {
  const request = dashboardRange.safeExtend({zone:chartZone.optional()}).safeParse(await readBody(event))
  if (!request.success) throw createError({ statusCode: 400 })
  return dashboardRegistrations(event.node.res,request.data,event.context.identity.scopes,request.data.zone)
})
