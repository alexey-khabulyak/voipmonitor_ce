type Event = { time: string | null, request: string | null, code: number | null }
type Timing = {
  duration: number | null, connect_duration: number | null, progress_time: number | null,
  post_bye_delay: number | string | null, bye: number | null,
}

// Sensor history contains offsets in µs but no CSeq. Only use unambiguous
// initial INVITE responses. A 200 on INFO, PRACK, re-INVITE or BYE is not an answer.
export function callTiming(cdr: Timing, history: Event[]) {
  const events = history.filter(e => e.time != null && Number.isSafeInteger(Number(e.time)) && Number(e.time) >= 0)
  const initial = events[0]?.request === 'INVITE'
  let progress: number | null = null
  let answer: number | null = null
  if (initial) {
    for (const e of events.slice(1)) {
      if (e.request === 'INVITE') continue // possible retransmission
      if (e.request || e.code == null) break
      if (e.code >= 180 && e.code < 190) progress ??= Number(e.time)
      if (e.code >= 200) {
        if (e.code < 300 && cdr.connect_duration != null && cdr.bye !== 0) answer = Number(e.time)
        break
      }
    }
  }
  const end = events.findIndex(e => e.request === 'BYE')
  const bye = end < 0 ? null : Number(events[end]!.time)
  const next = events[end + 1]
  const confirmation = cdr.bye !== 3 ? null
    : bye != null && next?.code === 200 && !next.request ? Number(next.time) - bye
    : cdr.post_bye_delay == null ? null : Math.round(Number(cdr.post_bye_delay) * 1e6)
  const estimate = cdr.duration != null && cdr.connect_duration != null && cdr.bye !== 0
    && cdr.duration >= cdr.connect_duration ? Math.round((cdr.duration - cdr.connect_duration) * 1e6) : null
  const connected = answer ?? estimate
  return {
    progress: progress ?? (cdr.progress_time == null ? null : Math.round(cdr.progress_time * 1e6)),
    progressFromCdr: progress == null,
    answer: connected, estimated: answer == null && connected != null, bye,
    confirmation,
  }
}
