import { sql } from 'kysely'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  try {
    const rows = await database().selectFrom('cdr')
      .innerJoin('cdr_rtp as r', join => join.onRef('r.cdr_ID', '=', 'cdr.ID').onRef('r.calldate', '=', 'cdr.calldate'))
      .where('cdr.ID', '=', sql<string>`cast(${id} as unsigned)`)
      .where('cdr.calldate', '=', date)
      .where('r.received', '>', 0)
      .select(['cdr.id_sensor',rtpDirection.as('direction'), streamMos.as('mos'),
        sql<string | null>`inet_ntoa(r.saddr)`.as('source'), sql<string | null>`inet_ntoa(r.daddr)`.as('destination'),
        'r.sport','r.dport','r.ssrc','r.received','r.loss','r.payload',
        'r.avgjitter_mult10','r.maxjitter_mult10','r.packet_loss_perc_mult1000'])
      .orderBy('direction').orderBy('r.received', 'desc').orderBy('r.ssrc').execute()
    // MySQL may return the BIGINT bit mask as a string.
    const lookup = rows.length ? await nativeHostLabels(database(),event.context.identity) : undefined
    return rows.map(({id_sensor,...row}) => ({
      ...row, sourceLabel:lookup?.(id_sensor,row.source,row.sport), destinationLabel:lookup?.(id_sensor,row.destination,row.dport),
      direction: row.direction == null ? null : Number(row.direction),
      mos: row.mos == null ? null : Number(row.mos),
    }))
  } catch (error) {
    console.error('RTP query failed', (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'RTP unavailable' })
  }
})
