import { jitterMs, lossPercent, reportedStream, type RtcpCapture } from './rtcp.ts'

export type RtpSample = {
  second: number, resets: number, received: number, lost: number, jitter: number | null, variation: number | null
}
export type QualityStream = {
  direction: 4 | 8, ssrc: number, payload: number | null,
  source: string, destination: string, sport: number, dport: number, samples: RtpSample[]
}
export interface QualityCapture extends RtcpCapture {
  streams: QualityStream[]
}
export type QualityPoint = {
  time: number, resets: number, loss: number, jitter: number | null, variation: number | null,
  lost: number, received: number | null, stream: QualityStream
}
export type Measure = 'loss' | 'jitter' | 'variation'

export function qualityPoints(capture: QualityCapture, receiver: boolean) {
  const rows: QualityPoint[] = []
  if (receiver) {
    for (const report of capture.reports) {
      if (!report.block) continue
      const stream = reportedStream(report, capture.streams)
      if (!stream) continue
      rows.push({ stream, resets: 0, time: report.time / 1000, loss: lossPercent(report.block.fraction),
        lost: report.block.lost, received: null, jitter: jitterMs(report.block.jitter, stream.payload), variation: null })
    }
  } else {
    for (const stream of capture.streams) {
      for (const s of stream.samples) {
        rows.push({ stream, resets: s.resets, time: s.second * 1000, received: s.received, lost: s.lost,
          loss: 100 * s.lost / (s.received + s.lost), jitter: s.jitter, variation: s.variation })
      }
    }
  }
  return rows.sort((a,b) => a.time - b.time)
}

export function nearestTime(times: number[], time: number) {
  let lo = 0, hi = times.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (times[mid]! < time) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && time - times[lo - 1]! <= times[lo]! - time ? lo - 1 : lo
}

// Separate paths at every missing second or unknown value. Thin dense
// traces per pixel while retaining both extremes and their time order.
export function traceSegments(points: QualityPoint[], key: Measure, pixel: (time: number) => number) {
  const paths: QualityPoint[][] = []
  let current: QualityPoint[] = []
  let last: QualityPoint | undefined
  let column: number | undefined
  let min: QualityPoint | undefined, max: QualityPoint | undefined
  function flush() {
    if (min && max) {
      if (min === max) current.push(min)
      else if (min.time < max.time) current.push(min, max)
      else current.push(max, min)
    }
    min = max = undefined
  }
  for (const point of points) {
    if (point[key] == null) continue
    const next = Math.floor(pixel(point.time))
    if (last && (point.time - last.time > 1000 || (point.resets > 0 && key !== 'loss'))) {
      flush()
      paths.push(current)
      current = []
    } else if (next !== column) flush()
    if (!min || point[key] < min[key]!) min = point
    if (!max || point[key] > max[key]!) max = point
    column = next
    last = point
  }
  flush()
  if (current.length) paths.push(current)
  return paths
}
