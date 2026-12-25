import { sql } from 'kysely'
import { callMapData } from '../../../../shared/callMap'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const key = sql<string>`cast(${id} as unsigned)`
  const db = database()
  const sip = await db.selectFrom('cdr').select([
    sql<string | null>`inet_ntoa(sipcallerip)`.as('source'), 'sipcallerport as sport',
    sql<string | null>`inet_ntoa(sipcalledip)`.as('destination'), 'sipcalledport as dport',
  ]).where('ID', '=', key).where('calldate', '=', date).executeTakeFirst()
  if (!sip) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
  const [streams, proxies, reader] = await Promise.all([
    db.selectFrom('cdr_rtp').select([
      sql<string | null>`inet_ntoa(saddr)`.as('source'), 'sport',
      sql<string | null>`inet_ntoa(daddr)`.as('destination'), 'dport',
    ]).distinct().where('cdr_ID', '=', key).where('calldate', '=', date).where('received', '>', 0)
      .orderBy('source').orderBy('sport').orderBy('destination').orderBy('dport').execute(),
    db.selectFrom('cdr_proxy').select(sql<string>`inet_ntoa(dst)`.as('ip')).distinct()
      .where('cdr_ID', '=', key).where('calldate', '=', date).execute(),
    geoReader(),
  ])
  return callMapData(sip, streams, proxies.map(p => p.ip), (await visibleAliases(database(),event.context.identity)).rows,
    ip => geoPlace(reader, ip), reader?.metadata.buildEpoch.toISOString().slice(0, 10) ?? null)
})
