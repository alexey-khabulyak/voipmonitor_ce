import { chartIntervals, intervalSlot, chartScale } from './chart-intervals.ts'
import type { ReadResponse } from './read-queries.ts'
import { sql } from 'kysely'
import { type DashboardRange, type GridConfig } from '../../shared/dashboard.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { chartStep } from '../../shared/cdrCharts.ts'
export async function dashboardGrid(res:ReadResponse,range:DashboardRange,group:GridConfig['group'],scopes?:Visibility[]) {
  const calls = filteredCalls(database(), callFilters.parse(range), Date.parse(range.to), undefined, scopes)
  const rows = await withRead(res, options => calls.select([
    summaryBuckets[group].as('bucket'), sql<number>`count(*)`.as('calls'),
    sql<number>`count(cdr.connect_duration)`.as('answered'),
    sql<number>`avg(cdr.connect_duration)`.as('acd'), sql<number>`avg(cdr.progress_time)`.as('pdd'),
    sql<number>`avg(nullif(nullif(cdr.a_mos_min_mult10, 0), 255))/10`.as('mosA'),
    sql<number>`avg(nullif(nullif(cdr.b_mos_min_mult10, 0), 255))/10`.as('mosB'),
    sql<number>`avg(cdr.a_packet_loss_perc_mult1000)/1000`.as('lossA'),
    sql<number>`avg(cdr.b_packet_loss_perc_mult1000)/1000`.as('lossB'),
    sql<number>`avg(cdr.a_delay_avg_mult100)/100`.as('delayA'),
    sql<number>`avg(cdr.b_delay_avg_mult100)/100`.as('delayB'),
  ]).groupBy('bucket').limit(5001).execute(options))
  if (rows.length > 5000) throw createError({ statusCode: 413 })
  return rows.map(({ bucket, ...values }) => ({ ...values, key: summaryBucketValue(group, bucket) }))
}

export async function dashboardRegistrations(res:ReadResponse,{from,to}:DashboardRange,scopes?:Visibility[],zone?:string) {
  const start = Date.parse(from), end = Date.parse(to), step = chartScale(start, end, chartStep(from, to, 0), zone)
  const a = sqlDate(new Date(start)), b = sqlDate(new Date(end))
  const visible = visibilityCondition(scopes, 'r')
  const query = (failed: boolean) => sql<{ slot:number, status_code:number, amount:number }>`
    select ${intervalSlot(sql`r.created_at`, start, step)} slot,
      ${storedRegistrationState(failed)} as status_code, ${failed ? sql`sum(r.counter)` : sql`count(*)`} amount
    from ${sql.table(failed ? 'register_failed' : 'register_state')} r
    where r.created_at >= ${a} and r.created_at < ${b} and ${visible}
    group by slot, status_code`
  const points = chartIntervals(start, end, step).map(period => ({
    ...period, counts: {} as Record<number, number>,
  }))
  await analyticsSnapshot(res, async snapshot => {
    for (const failed of [false, true]) {
      const compiled = query(failed).compile(database())
      for await (const row of snapshot.stream({ compile: () => compiled })) {
        const code = Number(row.status_code)
        // Failed attempts are counted only from the dedicated archive.
        if (failed || code !== 2) points[Number(row.slot)]!.counts[code] = Number(row.amount)
      }
    }
  })
  return points
}
