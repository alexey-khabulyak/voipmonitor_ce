import { sql } from 'kysely'
import type { callSource } from './cdr-query.ts'
import { summaryBucket, summaryBucketValue } from './cdr-summary.ts'
import type { Dimension } from '../../shared/cdrSummary.ts'

const maxValues = 500000
const maxGroups = 5000

// One snapshot for all metrics. Keep multiplicities, so percentiles also work
// for the overall row without transferring every individual call.
export function statisticsQuery(calls: ReturnType<typeof callSource>, dimension: Dimension, directories?: Parameters<typeof summaryBucket>[1]) {
  // Talk and PDD have independent histograms. A joint GROUP BY can
  // otherwise send every combination of durations back to the server.
  return calls.innerJoin(sql<{delayOnly:number}>`(select 0 as delayOnly union all select 1)`.as('metric'),
    join => join.on(sql<boolean>`metric.delayOnly = 0 or cdr.progress_time is not null`))
    .select([
      summaryBucket(dimension, directories).as('bucket'), 'metric.delayOnly',
      'cdr.lastSIPresponseNum as code',
      sql<number | null>`case when metric.delayOnly = 0 then cdr.connect_duration end`.as('talk'),
      sql<number | null>`case when metric.delayOnly = 1 then cdr.progress_time end`.as('pdd'),
      sql<number>`count(*)`.as('weight'),
    ]).groupBy(['bucket', 'cdr.lastSIPresponseNum', 'metric.delayOnly', 'talk', 'pdd'])
}

export type Bin = Awaited<ReturnType<ReturnType<typeof statisticsQuery>['execute']>>[number]

function distribution(budget: { values: number }) {
  const counts = new Map<number, number>()
  let sum = 0, samples = 0
  return {
    add(value: number | null, weight: number) {
      if (value == null) return
      const seconds = Number(value)
      if (!counts.has(seconds)) budget.values++
      counts.set(seconds, (counts.get(seconds) ?? 0) + weight)
      sum += seconds * weight
      samples += weight
    },
    result() {
      const ordered = [...counts].sort(([a], [b]) => a - b)
      function percentile(percent: number) {
        let rank = Math.ceil(samples * percent / 100)
        for (const [seconds, count] of ordered) {
          rank -= count
          if (rank <= 0) return seconds
        }
        return null
      }
      return { samples, sum, mean: samples ? sum / samples : null,
        p50: percentile(50), p90: percentile(90), p95: percentile(95) }
    },
  }
}

function percentage(n: number, denominator: number) {
  return denominator ? n * 100 / denominator : null
}

// VoIPmonitor sniffer charts.cpp, cChartSeries CDR stat defaults.
function accumulator(budget: { values: number }) {
  const talk = distribution(budget), pdd = distribution(budget)
  let calls = 0, network = 0, established = 0, eligible = 0
  return {
    add(bin: Bin) {
      const weight = Number(bin.weight)
      const code = Number(bin.code)
      pdd.add(bin.pdd, weight)
      if (Number(bin.delayOnly)) return
      calls += weight
      talk.add(bin.talk, weight)
      if (bin.talk != null || (code >= 200 && code < 500) || [600,603,604,607,608].includes(code))
        network += weight
      if (code < 300 || code >= 400) eligible += weight
      if ([200,480,486,600,603].includes(code)) established += weight
    },
    result(value: string) {
      const duration = talk.result(), delay = pdd.result()
      return { value, calls, answered: duration.samples, minutes: duration.sum / 60,
        asr: percentage(duration.samples, calls), acd: duration.mean, pdd: delay.mean,
        ner: percentage(network, calls), seer: percentage(established, eligible),
        network, established, eligible, delays: delay.samples,
        talk50: duration.p50, talk90: duration.p90, talk95: duration.p95,
        pdd50: delay.p50, pdd90: delay.p90, pdd95: delay.p95 }
    },
  }
}

export function statisticsAccumulator(dimension: Dimension) {
  const budget = { values: 0 }
  const total = accumulator(budget)
  const groups = new Map<string, ReturnType<typeof accumulator>>()
  let overflow = false
  return {
    add(bin: Bin) {
      if (overflow) return
      const value = summaryBucketValue(dimension, bin.bucket)
      let group = groups.get(value)
      if (!group) {
        if (groups.size >= maxGroups) { overflow = true; return }
        group = accumulator(budget)
        groups.set(value, group)
      }
      group.add(bin)
      total.add(bin)
      overflow = budget.values > maxValues
    },
    exceeded: () => overflow,
    result() {
      if (overflow) return null
      return { total: total.result(''), rows: Array.from(groups, ([value, group]) => group.result(value)) }
    },
  }
}

export async function cdrStatistics(bins: AsyncIterable<Bin> | Iterable<Bin>, dimension: Dimension) {
  const stats = statisticsAccumulator(dimension)
  for await (const bin of bins) {
    stats.add(bin)
    if (stats.exceeded()) return null
  }
  return stats.result()
}
