import type { RegistrationDetails, RegistrationRelated, RegistrationTechnical } from '../../../shared/registrations'

export default defineEventHandler(async (event): Promise<RegistrationDetails | RegistrationRelated | { technical: RegistrationTechnical }> => {
  const parsed = detailParams.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode:400, statusMessage:'Invalid registration key' })
  const q = parsed.data
  const row = await readRegistration(event, q)
  if ('technical' in row) return row
  const masked = 'match' in row
  const result: RegistrationRelated | RegistrationDetails = {
    ...registrationRange(q), events:[], calls:[], incomplete:false, more:false,
    ...(masked ? {} : { sip:row.sip, capture:row.file.status }),
  }
  if (q.tab === 'overview') return result
  const related = relatedRegistrations(q, masked ? row.match : row, event.context.identity.scopes)
  if (!related) return { ...result, incomplete:true }
  try {
    if (related.calls) {
      const { rows } = await related.calls.execute(database())
      result.more = rows.length > relatedPageSize
      result.calls = rows.slice(0, relatedPageSize).map(r => ({
        ...relatedCdr(r, event.context.identity.numberMask), endpoint:Number(r.endpoint),
      }))
    } else {
      const { rows } = await related.events.execute(database())
      result.more = rows.length > relatedPageSize
      result.events = rows.slice(0, relatedPageSize).map(({ id, time, source, state, counter, expires, agent }) => ({
        id, time, source, state:Number(state), counter, expires, ...(masked ? {} : { agent }),
      }))
    }
    return result
  } catch {
    throw createError({ statusCode:503, statusMessage:'Registration history unavailable' })
  }
})
