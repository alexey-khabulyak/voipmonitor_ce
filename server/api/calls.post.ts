import { z } from 'zod'
import { templateGroups } from '../../shared/cdrTemplates'

const combinedQuery = z.strictObject({
  filters: z.record(z.string(), z.union([z.number(), z.string()])),
  groups: templateGroups,
})

export default defineEventHandler(async event => {
  const parsed = combinedQuery.safeParse(await readBody(event))
  if (!parsed.success || ['hours', 'from', 'to'].some(key => key in parsed.data.filters))
    throw createError({ statusCode: 400, statusMessage: 'Invalid template combination' })
  checkDtmf(event, parsed.data.filters, parsed.data.groups)
  return callJournal(event, parsed.data.filters, parsed.data.groups)
})
