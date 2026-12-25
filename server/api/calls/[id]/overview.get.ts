import { sql } from 'kysely'

export default defineEventHandler(async event => {
  const { id, date } = readCallKey(event)
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const key = sql<string>`cast(${id} as unsigned)`
  const db = database()
  try {
    const rows = await db.selectFrom('cdr')
      .leftJoin('cdr_reason as sip', 'sip.id', 'cdr.reason_sip_text_id')
      .leftJoin('cdr_reason as q', 'q.id', 'cdr.reason_q850_text_id')
      .leftJoin('cdr_rtp as r', join => join.onRef('r.cdr_ID', '=', 'cdr.ID').onRef('r.calldate', '=', 'cdr.calldate')
        .on(sql<boolean>`(r.flags & 2) = 2`))
      .where('cdr.ID', '=', key).where('cdr.calldate', '=', date)
      .select(['cdr.duration', 'cdr.connect_duration', 'cdr.progress_time', 'cdr.post_bye_delay',
        'cdr.response_time_100 as trying', 'cdr.response_time_xxx as response', 'cdr.first_rtp_time as firstRtp',
        'cdr.bye', 'cdr.reason_sip_cause as sipCause', cdrText('sip.reason', event.context.identity.numberMask).as('sipReason'),
        'cdr.reason_q850_cause as q850Cause', cdrText('q.reason', event.context.identity.numberMask).as('q850Reason'), 'cdr.a_rtp_ptime', 'cdr.b_rtp_ptime',
        rtpDirection.as('direction'), sql<string | null>`inet_ntoa(r.saddr)`.as('ip'),
        'r.sport', 'r.payload', 'r.received', 'r.loss', 'r.avgjitter_mult10', 'r.maxjitter_mult10'])
      .orderBy('r.received', 'desc').orderBy('r.ssrc').execute()
    const cdr = rows[0]
    if (!cdr) throw createError({ statusCode: 404, statusMessage: 'Call not found' })
    const events = await db.selectFrom('cdr_siphistory as h')
      .leftJoin('cdr_sip_request as req', 'req.id', 'h.SIPrequest_id')
      .where('h.cdr_ID', '=', key).where('h.calldate', '=', date)
      .select(['h.time', 'req.request', 'h.SIPresponseNum as code'])
      .orderBy('h.time').execute()
    function stream(side: 4 | 8) {
      const row = rows.find(r => Number(r.direction) === side)
      if (!row) return null
      return { ip: row.ip, port: row.sport, payload: row.payload, received: row.received, lost: row.loss,
        jitter: row.avgjitter_mult10, peak: row.maxjitter_mult10, ptime: side === 4 ? row.a_rtp_ptime : row.b_rtp_ptime }
    }
    const { trying, response, firstRtp, bye, sipCause, sipReason, q850Cause, q850Reason } = cdr
    return { timing: callTiming(cdr, events), trying, response, firstRtp, bye, sipCause, sipReason,
      q850Cause, q850Reason, a: stream(4), b: stream(8) }
  } catch (error) {
    if (isError(error) && error.statusCode === 404) throw error
    console.error('CDR overview failed', (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'Overview unavailable' })
  }
})
