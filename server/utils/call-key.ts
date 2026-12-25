import { validCallDate } from '../../shared/callDate.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'
import { sql } from 'kysely'
import type { H3Event } from 'h3'
import { z } from 'zod'
import { maxSelectedCalls } from '../../shared/cdr.ts'

export const recordKey = z.strictObject({
  ID: z.string().regex(/^[1-9]\d{0,19}$/).refine(id => id.length < 20 || id <= '18446744073709551615'),
  calldate: z.string().refine(validCallDate),
})
export const selectedKeys = z.array(recordKey).min(1).max(maxSelectedCalls)

export function readCallKey(event: H3Event) {
  const parsed = recordKey.safeParse({ ID: getRouterParam(event, 'id'), calldate: getQuery(event).date })
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid call key' })
  return { id: parsed.data.ID, date: parsed.data.calldate }
}

export async function readLeg(id: string, date: string, scopes?: Visibility[]) {
  const leg = await database().selectFrom('cdr').select(['ID', 'calldate', 'caller', 'called'])
    .where(visibilityCondition(scopes))
    .where('ID', '=', sql<string>`cast(${id} as unsigned)`).where('calldate', '=', date).executeTakeFirst()
  if (!leg) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
  return leg
}
