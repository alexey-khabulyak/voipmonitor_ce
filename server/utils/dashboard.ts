import type { collectReportRows } from './report-data.ts'
import type { DashboardRange } from '../../shared/dashboard.ts'
import { rtpSides } from '../../shared/rtp.ts'

export function dashboardData(range: DashboardRange, data: Awaited<ReturnType<typeof collectReportRows>>) {
  if (!data) return null
  const { summary, chart } = data

  // Keep the detail behind each link in the journal. Only send the data shown by the widgets.
  const sides = rtpSides.map(side => {
    const { streams, calls, Mos, Jitter, Loss } = chart.all[side]
    return { side, streams, calls, Mos, Jitter, Loss }
  })
  function top(source: boolean) {
    return rtpSides.flatMap(side => chart!.all[side].ips
      .filter(ip => ip.source === source)
      .map(({ ip, streams, calls, Mos }) => ({ side, ip, streams, calls, Mos })))
      .sort((a, b) => b.streams - a.streams || a.ip.localeCompare(b.ip, 'en', { numeric: true }) || a.side.localeCompare(b.side))
      .slice(0, 10)
  }
  const sip = summary.rows.map(({ value, calls }) => ({ value, calls }))
    .sort((a, b) => b.calls - a.calls || a.value.localeCompare(b.value))
  const points = chart.points.map(({ from, to, calls, answered, asr, acd, pdd }) =>
    ({ from, to, calls, answered, asr, acd, pdd }))
  return { range, total: summary.total, sip, points, sides, unknown: chart.all.unknown,
    sources: top(true), destinations: top(false) }
}
