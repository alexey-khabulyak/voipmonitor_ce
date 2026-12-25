import { z } from 'zod'
import { dashboardRange, gridGroups } from '../../shared/dashboard'

const request = z.strictObject({ range: dashboardRange, group: z.enum(gridGroups) })
export default defineEventHandler(async event => {
  const parsed = request.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400 })
  const { range, group } = parsed.data
  return dashboardGrid(event.node.res,range,group,event.context.identity.scopes)
})
