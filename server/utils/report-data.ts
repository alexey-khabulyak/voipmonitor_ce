import { chartScale, type ChartScale } from './chart-intervals.ts'
import type { ReadResponse } from './read-queries.ts'
import type { Visibility } from '../../shared/visibility.ts'
import type { Kysely } from 'kysely'
import { analyticsSnapshot, type Schema } from './db.ts'
import { callFilters } from './filters.ts'
import { filteredCalls } from './cdr-query.ts'
import { statisticsAccumulator, statisticsQuery, type Bin } from './cdr-statistics.ts'
import { chartReport, chartStreams, timelineQuery } from './cdr-charts.ts'
import { chartStep, qualityKeys } from '../../shared/cdrCharts.ts'
import type { SummaryDefinition } from '../../shared/reportSchedule.ts'
import type { ReportFilters, ReportResult } from '../../shared/reports.ts'
import { rtpSides } from '../../shared/rtp.ts'

export async function collectReportRows(db: Kysely<Schema>, filters: Pick<ReportFilters, 'from' | 'to'> & Partial<ReportFilters>, scopes?: Visibility[], definition?: SummaryDefinition, res?: ReadResponse, zone?: string) {
  const start = Date.parse(filters.from)
  const step = chartScale(start, Date.parse(filters.to), chartStep(filters.from, filters.to, 0), zone)
  const query = callFilters.parse(filters)
  return analyticsSnapshot(res, async snapshot => {
    const calls = filteredCalls(db, query, Date.parse(filters.to), undefined, scopes)
    const traffic = await snapshot.all(timelineQuery(calls, start, step))
    // The streams are lazy. Consume both sequentially in this snapshot.
    return aggregateReportRows(filters, {
      bins: snapshot.stream(statisticsQuery(calls, definition?.dimension ?? 'summarySip')),
      step, traffic, streams: snapshot.stream(chartStreams(calls, start, step, 'number' in filters ? 'report' : 'dashboard')), definition,
    })
  })
}

type Stats = ReturnType<ReturnType<typeof statisticsAccumulator>['result']>

export function summaryStatistics(stats: Stats, definition: SummaryDefinition) {
  if (!stats) return null
  const rows = stats.rows.map(({value,calls,answered,asr,acd,pdd,minutes}) =>
    ({value,calls,answered,asr,acd,pdd,minutes})).sort((a,b)=>b.calls-a.calls || a.value.localeCompare(b.value))
  return { definition, rows, total: stats.total }
}

export async function aggregateReportRows(filters: Pick<ReportFilters, 'from' | 'to'>, data: {
  step?: ChartScale, bins: AsyncIterable<Bin> | Iterable<Bin>, definition?: SummaryDefinition,
  traffic: Parameters<typeof chartReport>[3], streams: Parameters<typeof chartReport>[4],
}) {
  const { definition } = data
  const groups = definition && statisticsAccumulator(definition.dimension)
  const sip = statisticsAccumulator('summarySip')
  for await (const bin of data.bins) {
    groups?.add(bin)
    sip.add(definition ? { ...bin, bucket: bin.code } : bin)
    if (groups?.exceeded() || sip.exceeded()) return null
  }
  const grouped = definition && groups && summaryStatistics(groups.result(), definition)
  const summary = sip.result()
  if (!summary || grouped === null) return null

  const issues = rtpSides.flatMap(side => qualityKeys.map(key => ({ side, key, calls: 0, streams: 0 })))
  const chart = await chartReport(Date.parse(filters.from), Date.parse(filters.to),
    data.step ?? chartStep(filters.from, filters.to, 0), data.traffic, data.streams, [], (stream, side) => {
      const issue = issues.find(item => item.side === side && item.key === stream.breakdown)!
      issue.streams += Number(stream.streams)
      issue.calls += Number(stream.calls)
    })
  return chart && { summary, grouped, chart, issues }
}

export function reportData(filters: ReportFilters, data: Awaited<ReturnType<typeof collectReportRows>>): ReportResult | null {
  if (!data) return null
  const { summary, grouped, chart, issues } = data
  function quality({ calls, streams, Mos, Loss, Jitter }: ReportResult['sides']['rtpA']) {
    return { calls, streams, Mos, Loss, Jitter }
  }
  const sip = summary.rows.map(({ value, calls, answered, minutes, asr, acd, pdd }) =>
    ({ value, calls, answered, minutes, asr, acd, pdd })).sort((a,b) => b.calls - a.calls || Number(a.value) - Number(b.value))
  const points = chart.points.map(({ from, to, calls, answered, asr, acd, pdd, rtpA, rtpB }) =>
    ({ from, to, calls, answered, asr, acd, pdd, rtpA: quality(rtpA), rtpB: quality(rtpB) }))
  return { filters, grouped: grouped && { definition: grouped.definition, rows: grouped.rows }, total: summary.total, generated: Date.now(), sip, issues, points, unknown: chart.all.unknown,
    sides: { rtpA: quality(chart.all.rtpA), rtpB: quality(chart.all.rtpB) } }
}
