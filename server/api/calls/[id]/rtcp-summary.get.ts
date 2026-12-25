import { sql } from 'kysely'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  const rows = await database().selectFrom('cdr')
    .leftJoin('cdr_rtp as r', join => join.onRef('r.cdr_ID', '=', 'cdr.ID').onRef('r.calldate', '=', 'cdr.calldate')
      .on('r.received', '>', 0))
    .where('cdr.ID', '=', sql<string>`cast(${id} as unsigned)`).where('cdr.calldate', '=', date)
    .select([
      'cdr.a_rtcp_loss', 'cdr.b_rtcp_loss',
      'cdr.a_rtcp_avgfr_mult10', 'cdr.b_rtcp_avgfr_mult10',
      'cdr.a_rtcp_maxfr', 'cdr.b_rtcp_maxfr',
      'cdr.a_rtcp_avgjitter_mult10', 'cdr.b_rtcp_avgjitter_mult10',
      'cdr.a_rtcp_maxjitter', 'cdr.b_rtcp_maxjitter',
      'cdr.a_rtcp_avgrtd_mult10', 'cdr.b_rtcp_avgrtd_mult10',
      'cdr.a_rtcp_maxrtd_mult10', 'cdr.b_rtcp_maxrtd_mult10',
      rtpDirection.as('direction'), sql<number>`(r.flags & 2)`.as('primary'),
      sql<string | null>`inet_ntoa(r.saddr)`.as('source'), sql<string | null>`inet_ntoa(r.daddr)`.as('destination'),
      'r.sport', 'r.dport', 'r.ssrc', 'r.payload', 'r.loss', 'r.received', 'r.avgjitter_mult10', 'r.maxjitter_mult10',
    ])
    .orderBy('r.received', 'desc').execute()
  const cdr = rows[0]
  if (!cdr) throw createError({ statusCode: 404 })
  const streams = rows.filter(r => r.received != null).map(row => ({
    direction: row.direction == null ? null : Number(row.direction), primary: Number(row.primary) === 2,
    source: row.source, destination: row.destination, sport: row.sport, dport: row.dport,
    ssrc: row.ssrc, payload: row.payload, lost: row.loss, received: row.received,
    jitter: row.avgjitter_mult10, peak: row.maxjitter_mult10,
  }))
  const sides = (['a','b'] as const).map(side => ({
    direction: side === 'a' ? 4 : 8,
    lost: cdr[`${side}_rtcp_loss`],
    fraction: cdr[`${side}_rtcp_avgfr_mult10`],
    maxFraction: cdr[`${side}_rtcp_maxfr`],
    jitter: cdr[`${side}_rtcp_avgjitter_mult10`],
    peak: cdr[`${side}_rtcp_maxjitter`],
    roundTrip: cdr[`${side}_rtcp_avgrtd_mult10`],
    maxRoundTrip: cdr[`${side}_rtcp_maxrtd_mult10`],
  }))
  return { streams, sides }
})
