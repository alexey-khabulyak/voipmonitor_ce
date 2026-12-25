import { sql } from 'kysely'
import { visibilityCondition } from '../../../utils/visibility'
import { exactLegMatch, legCandidate, publicLeg } from '../../../utils/call-legs'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const { scopes, numberMask } = event.context.identity
  const idField = await resolveCallIdField(database())
  const base = database().selectFrom('cdr')
    .where(visibilityCondition(scopes))
    .leftJoin('cdr_next as n', join => join.onRef('cdr.ID', '=', 'n.cdr_ID').onRef('cdr.calldate', '=', 'n.calldate'))
    .select(['cdr.ID', 'cdr.calldate', 'caller', 'called', 'duration', 'lastSIPresponseNum',
      sql.ref<string|null>(idField).as('callId'), sql<string | null>`inet_ntoa(sipcallerip)`.as('source'),
      sql<string | null>`inet_ntoa(sipcalledip)`.as('destination')])
  const key = sql<string>`cast(${id} as unsigned)`
  const current = await base.select('n.match_header as header')
    .where('cdr.ID', '=', key).where('cdr.calldate', '=', date).executeTakeFirst()
  if (!current) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
  const others = base.where(eb => eb.or([eb('cdr.ID', '!=', key), eb('cdr.calldate', '!=', date)]))
    .orderBy('cdr.calldate').orderBy('cdr.ID')
  const match = exactLegMatch(current,idField)
  const limit = 30
  const from = sql<string>`date_sub(${date}, interval 1 hour)`
  const to = sql<string>`date_add(${date}, interval 1 hour)`
  const matches = match ? await others.select(match.reason)
    .where('cdr.calldate', '>=', from).where('cdr.calldate', '<=', to)
    .where('n.calldate', '>=', from).where('n.calldate', '<=', to)
    .where(match.condition).limit(limit + 1).execute() : []
  const nearby = await others
    .where('cdr.calldate', '>=', sql<string>`date_sub(${date}, interval 10 second)`)
    .where('cdr.calldate', '<=', sql<string>`date_add(${date}, interval 10 second)`)
    .limit(501).execute()
  const candidates = nearby.slice(0, 500).flatMap(row => {
    if (matches.some(e => e.ID === row.ID && e.calldate === row.calldate)) return []
    const reason = legCandidate(current, row)
    return reason ? [{ ...row, reason } as const] : []
  })
  return {
    matches: matches.slice(0, limit).map(row => publicLeg(row, numberMask)),
    candidates: candidates.slice(0, Math.max(0, limit - matches.length)).map(row => publicLeg(row, numberMask)),
    limited: nearby.length > 500 || matches.length + candidates.length > limit,
  }
})
