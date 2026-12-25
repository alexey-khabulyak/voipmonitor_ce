import { sql } from 'kysely'
import type { callSource } from './cdr-query.ts'
import { chartIntervals, intervalSlot, type ChartScale } from './chart-intervals.ts'
import { rtpDirection, streamMos } from './rtp-query.ts'
import { qualityKeys, qualityRanges, type Quality } from '../../shared/cdrCharts.ts'
import { issueRules } from '../../shared/reports.ts'
import type { RtpSide } from '../../shared/rtp.ts'

type Calls = ReturnType<typeof callSource>

// calldate is UTC DATETIME. Avoid conversion via the MySQL session timezone.
function chartSlot(start: number, step: ChartScale, timeField?: 'callend') {
  const stamp = timeField === 'callend' ? sql`cdr.callend` : sql`cdr.calldate`
  return intervalSlot(stamp, start, step).as('slot')
}

export function timelineQuery(calls: Calls, start: number, step: ChartScale, timeField?: 'callend') {
  return calls.select([chartSlot(start, step, timeField),
    sql<number>`count(*)`.as('calls'),
    sql<number>`count(cdr.connect_duration)`.as('answered'),
    sql<number | null>`avg(cdr.connect_duration)`.as('acd'),
    sql<number | null>`avg(cdr.a_delay_avg_mult100)`.as('aDelay'),
    sql<number | null>`avg(cdr.b_delay_avg_mult100)`.as('bDelay'),
    sql<number | null>`avg(cdr.a_rtcp_avgrtd_mult10)`.as('aRtt'),
    sql<number | null>`avg(cdr.b_rtcp_avgrtd_mult10)`.as('bRtt'),
    sql<number | null>`avg(cdr.a_rtcp_avgjitter_mult10)`.as('aRtcpJitter'),
    sql<number | null>`avg(cdr.b_rtcp_avgjitter_mult10)`.as('bRtcpJitter'),
    sql<number | null>`avg(cdr.progress_time)`.as('pdd'),
  ]).groupBy('slot')
}

// Group before joining RTP so a CDR with several streams still counts once.
export function chartSipResponses(calls: Calls, start: number, step: ChartScale) {
  return calls.where('cdr.lastSIPresponseNum', '>=', 100).where('cdr.lastSIPresponseNum', '<=', 699)
    .select([chartSlot(start, step), 'cdr.lastSIPresponseNum as code', sql<number>`count(*)`.as('calls')])
    .groupBy(['slot', 'cdr.lastSIPresponseNum'])
}

export function chartCodecs(calls: Calls, start: number, step: ChartScale) {
  return calls.where('cdr.payload', '>=', 0).select([chartSlot(start, step),
    'cdr.payload as code', sql<number>`count(*)`.as('calls')]).groupBy(['slot', 'cdr.payload'])
}
export function attachCodecs(points: { codecs: Record<number, number> }[], counts: SipCount[]) {
  for (const row of counts) if (row.code != null) points[Number(row.slot)]!.codecs[row.code] = Number(row.calls)
}

function rtpSource(calls: Calls) {
  return calls.innerJoin('cdr_rtp as r', join => join.onRef('r.cdr_ID', '=', 'cdr.ID')
    .onRef('r.calldate', '=', 'cdr.calldate'))
    .where('r.received', '>', 0)
}

const ranges = { Mos: qualityRanges('Mos'), Loss: qualityRanges('Loss'), Jitter: qualityRanges('Jitter') }
const measurement = { Mos: streamMos, Loss: sql`r.packet_loss_perc_mult1000`, Jitter: sql`r.avgjitter_mult10` }
type Breakdown = 'total' | 'source' | 'destination' | Quality

// Each CDR belongs to one slot. Count it once per direction and breakdown
// inside that slot; slot counts can then be added without keeping CDR keys.
export function chartStreams(calls: Calls, start: number, step: ChartScale, view: 'chart' | 'dashboard' | 'report' = 'chart') {
  const parts: Breakdown[] = ['total']
  if (view !== 'report') parts.push('source', 'destination')
  if (view !== 'dashboard') parts.push(...qualityKeys)
  const kinds = sql<{breakdown: Breakdown}>`(${sql.join(parts.map(part => sql`select ${part} as breakdown`), sql` union all `)})`
  const buckets = view === 'dashboard' ? sql`` : sql.join(qualityKeys.map(key => {
    const value = measurement[key]
    if (view === 'report') {
      // Count distinct calls for a whole issue, even across multiple bins.
      const test = key === 'Mos' ? sql`${value} < ${issueRules[key].bound}` : sql`${value} >= ${issueRules[key].bound}`
      return sql`when ${key} then case when ${test} then 1 end`
    }
    const bins = ranges[key].map((r, i) => sql`when ${value} between ${r.start} and ${r.end} then ${i}`)
    return sql`when ${key} then case ${sql.join(bins, sql` `)} end`
  }), sql` `)
  return rtpSource(calls).crossJoin(kinds.as('kind'))
    .where(sql<boolean>`(kind.breakdown = 'total' or ${rtpDirection} in (4,8))`)
    .select([chartSlot(start, step), rtpDirection.as('direction'), 'kind.breakdown',
      sql<number | null>`case kind.breakdown when 'total' then 0 when 'source' then r.saddr
        when 'destination' then r.daddr ${buckets} end`.as('groupValue'),
      sql<number>`count(distinct concat(cdr.calldate, '/', cdr.ID))`.as('calls'),
      sql<number>`count(*)`.as('streams'),
      sql<number | null>`sum(${streamMos})`.as('mosSum'), sql<number>`count(${streamMos})`.as('mosN'),
      sql<number | null>`sum(r.packet_loss_perc_mult1000)`.as('lossSum'), sql<number>`count(r.packet_loss_perc_mult1000)`.as('lossN'),
      sql<number | null>`sum(r.avgjitter_mult10)`.as('jitterSum'), sql<number>`count(r.avgjitter_mult10)`.as('jitterN')])
    .groupBy(['slot', 'direction', 'kind.breakdown', 'groupValue'])
    .having(sql<boolean>`groupValue is not null`)
}

type Traffic = Awaited<ReturnType<ReturnType<typeof timelineQuery>['execute']>>[number]
type SipCount = Awaited<ReturnType<ReturnType<typeof chartSipResponses>['execute']>>[number]
type Stream = Awaited<ReturnType<ReturnType<typeof chartStreams>['execute']>>[number]

function sample(scale: number) {
  let n = 0, sum = 0
  return {
    add(value: number | null, samples: number) {
      n += Number(samples)
      sum += Number(value)
    },
    mean: () => n ? sum / (n * scale) : null,
  }
}

function counter() {
  let calls = 0, streams = 0
  return {
    add(row: Stream) {
      calls += Number(row.calls)
      streams += Number(row.streams)
    },
    result: () => ({ calls, streams }),
  }
}
function stats() {
  const count = counter()
  const mos = sample(10), loss = sample(1000), jitter = sample(10)
  return {
    add(row: Stream) {
      count.add(row)
      mos.add(row.mosSum, row.mosN)
      loss.add(row.lossSum, row.lossN)
      jitter.add(row.jitterSum, row.jitterN)
    },
    result: () => ({ ...count.result(), Mos: mos.mean(), Loss: loss.mean(), Jitter: jitter.mean() }),
  }
}

function group() {
  const total = stats()
  const sources = new Map<number, ReturnType<typeof stats>>()
  const destinations = new Map<number, ReturnType<typeof stats>>()
  function addresses(entries: typeof sources, source: boolean) {
    return Array.from(entries, ([value, entry]) => ({
      source, ip: [24,16,8,0].map(shift => (value >>> shift) & 255).join('.'), ...entry.result(),
    }))
  }
  const bins = { Mos: ranges.Mos.map(counter), Loss: ranges.Loss.map(counter), Jitter: ranges.Jitter.map(counter) }
  return {
    add(row: Stream) {
      const key = Number(row.groupValue)
      const kind = row.breakdown
      if (kind === 'total') total.add(row)
      else if (kind === 'source' || kind === 'destination') {
        const ips = kind === 'source' ? sources : destinations
        let entry = ips.get(key)
        if (!entry) { entry = stats(); ips.set(key, entry) }
        entry.add(row)
      } else bins[kind][key]!.add(row)
    },
    size: () => sources.size + destinations.size,
    result: () => ({
      ...total.result(),
      ips: [...addresses(sources, true), ...addresses(destinations, false)],
      bins: { Mos: bins.Mos.map(b => b.result()), Loss: bins.Loss.map(b => b.result()), Jitter: bins.Jitter.map(b => b.result()) },
    }),
  }
}

function section() {
  const groups = { rtpA: group(), rtpB: group() }
  let unknown = 0
  return {
    add(stream: Stream, side?: RtpSide) {
      if (!side) { unknown += Number(stream.streams); return 0 }
      const target = groups[side]
      const before = target.size()
      target.add(stream)
      return target.size() - before
    },
    result: () => ({ rtpA: groups.rtpA.result(), rtpB: groups.rtpB.result(), unknown }),
  }
}

export function timelinePoints(start: number, end: number, step: ChartScale, traffic: Traffic[], sip: SipCount[]) {
  const bySlot = new Map(traffic.map(row => [Number(row.slot), row]))
  const points = chartIntervals(start, end, step).map(({from, to}, index) => {
    const data = bySlot.get(index)
    const calls = Number(data?.calls ?? 0), answered = Number(data?.answered ?? 0)
    return { from, to, minimum: 0, average: 0, peak: 0, immediate: null as number | null, calls, cps: calls * 1000 / (to - from), answered, codecs: {} as Record<number, number>, responses: {} as Record<number, number>,
      mediaA: { Rtt: data?.aRtt == null ? null : Number(data.aRtt) / 10, RtcpJitter: data?.aRtcpJitter == null ? null : Number(data.aRtcpJitter) / 10, Delay: data?.aDelay == null ? null : Number(data.aDelay) / 100, },
      mediaB: { Rtt: data?.bRtt == null ? null : Number(data.bRtt) / 10, RtcpJitter: data?.bRtcpJitter == null ? null : Number(data.bRtcpJitter) / 10, Delay: data?.bDelay == null ? null : Number(data.bDelay) / 100, },
      asr: calls ? 100 * answered / calls : null,
      acd: data?.acd == null ? null : Number(data.acd), pdd: data?.pdd == null ? null : Number(data.pdd) }
  })
  for (const row of sip) {
    if (row.code != null) points[Number(row.slot)]!.responses[row.code] = Number(row.calls)
  }
  return points
}

// Only the common selection needs full RTP detail. Each comparison returns at most
// two direction totals per interval, irrespective of how many streams match.
export function seriesStreams(calls: Calls, start: number, step: ChartScale) {
  return rtpSource(calls)
    .select([chartSlot(start, step), rtpDirection.as('direction'), sql<number>`count(*)`.as('streams'),
      sql<number | null>`avg(${streamMos})`.as('Mos'),
      sql<number | null>`avg(r.packet_loss_perc_mult1000)`.as('Loss'),
      sql<number | null>`avg(r.avgjitter_mult10)`.as('Jitter')])
    .where(rtpDirection, 'in', [4, 8]).groupBy(['slot', rtpDirection])
}

type DirectionTotal = Awaited<ReturnType<ReturnType<typeof seriesStreams>['execute']>>[number]
export function comparisonPoints(start: number, end: number, step: ChartScale, traffic: Traffic[], sip: SipCount[], totals: DirectionTotal[]) {
  const bySide = new Map(totals.map(row => [row.slot + '/' + row.direction, row]))
  function side(index: number, direction: number) {
    const data = bySide.get(index + '/' + direction)
    return { streams: Number(data?.streams ?? 0),
      Mos: data?.Mos == null ? null : Number(data.Mos) / 10,
      Loss: data?.Loss == null ? null : Number(data.Loss) / 1000,
      Jitter: data?.Jitter == null ? null : Number(data.Jitter) / 10 }
  }
  return timelinePoints(start, end, step, traffic, sip).map((point, index) =>
    ({ ...point, rtpA: { ...side(index, 4), ...point.mediaA }, rtpB: { ...side(index, 8), ...point.mediaB } }))
}

export async function chartReport(start: number, end: number, step: ChartScale, traffic: Traffic[], streams: AsyncIterable<Stream> | Iterable<Stream>,
  sip: SipCount[] = [], onIssue?: (stream: Stream, side: RtpSide) => void) {
  const all = section()
  const slots = chartIntervals(start, end, step).map(section)
  let addresses = 0
  for await (const stream of streams) {
    const side = Number(stream.direction) === 4 ? 'rtpA' : Number(stream.direction) === 8 ? 'rtpB' : undefined
    if (side && onIssue && qualityKeys.some(key => key === stream.breakdown)) {
      onIssue(stream, side)
      continue
    }
    addresses += all.add(stream, side) + slots[Number(stream.slot)]!.add(stream, side)
    if (addresses > 20000) return null
  }
  const points = timelinePoints(start, end, step, traffic, sip).map((point, i) => {
    const { rtpA, rtpB, unknown } = slots[i]!.result()
    return { ...point, unknown, rtpA: { ...rtpA, ...point.mediaA }, rtpB: { ...rtpB, ...point.mediaB } }
  })
  return { points, all: all.result(), step: typeof step === 'number' ? step : 86400 }
}
