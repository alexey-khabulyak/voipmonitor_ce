import type { LiveCall, LiveCdr } from '../../shared/live.ts'
import type { CallSnapshot } from './live-calls.ts'
import type { DetailData } from './live-details.ts'
import { relatedCdr } from './number-mask.ts'
import { sipMethods } from '../../shared/cdrSearch.ts'
import { strictestMask, type NumberMask, type Visibility } from '../../shared/visibility.ts'
import { liveVisibility } from './visibility.ts'
import { legIdentifier } from './call-legs.ts'

type Send = (frame:string) => void
type Watch = {
  id:string, mask?:NumberMask, scopes:Visibility[], visible?:(row:LiveCall)=>boolean, canReadCdr:boolean,
  clients:Set<Send>, controller:AbortController, last?:string, busy:boolean,
  row?:LiveCall, ended?:number, retryAt:number, finished:boolean
}

const methods = new Set<string>(sipMethods)

// Project before serialization and caching. Keep addresses and numeric fields from
// parseLiveInfo, but never forward vendor method names, codec or extra fields.
function maskedDetails(data:DetailData, mask:NumberMask):DetailData {
  const { state, packets, omitted, candidates, more } = data
  return {
    state, omitted, more,
    packets: packets?.map(({ time, from, to, code, method, cseq, bytes }) => ({
      time, from, to, code, cseq, bytes, method: code ? '' : methods.has(method) ? method : '—',
    })),
    candidates: candidates?.map(row => relatedCdr(row, mask)),
  }
}

export function createDetailFeed(
  info:(row:LiveCall,signal:AbortSignal,visible?: (row:LiveCall)=>boolean)=>Promise<DetailData>,
  lookup:(row:LiveCall,scopes:Visibility[])=>Promise<LiveCdr[]>
) {
  let active:CallSnapshot['calls'] = new Map()
  const watches = new Map<string,Watch>()
  // A row can disappear between the user's click and the next Manager snapshot.
  const recent = new Map<string,{ row:LiveCall, seen:number }>()
  function publish(id:string, watch:Watch, data:DetailData) {
    if (watch.controller.signal.aborted) return
    const payload = watch.mask ? maskedDetails(data,watch.mask) : data
    const frame = JSON.stringify({channel:'calls.info:'+id,...payload})
    if (frame === watch.last) return
    watch.last = frame
    for (const send of watch.clients) send(frame)
  }

  function revoke(key:string, watch:Watch) {
    watches.delete(key)
    watch.controller.abort()
    const frame = JSON.stringify({channel:'calls.info:'+watch.id,state:'unknown'})
    for (const send of watch.clients) send(frame)
    watch.clients.clear()
  }

  async function update(key:string, watch:Watch, snapshot:CallSnapshot, now:number) {
    const { id, visible } = watch
    const current = snapshot.calls.get(id)
    const row = current ?? watch.row ?? recent.get(id)?.row
    // Check changes even during a Manager read or a pending CDR lookup.
    if (visible && (!row || !visible(row))) return revoke(key,watch)
    if (watch.busy || watch.finished) return
    if (!row) return publish(id,watch,{state:'unknown'})
    watch.row = row
    if (current) {
      watch.ended = undefined
      watch.retryAt = 0
      watch.busy = true
      try {
        const data = await info(row,watch.controller.signal,visible)
        if (watch.controller.signal.aborted) return
        if (data.state === 'unknown') return revoke(key,watch)
        if (active.has(id)) publish(id,watch,data)
      }
      catch { publish(id,watch,{state:'unavailable'}) }
      finally { watch.busy = false }
      return
    }

    // A missing sensor or a truncated list is not evidence of hangup.
    const { sensors, failed, limited } = snapshot.status
    const sensor = sensors.find(s => s.id === row.sensorId)
    if (!sensor || (snapshot.failedIds?.includes(sensor.id) ?? failed.includes(sensor.name)) ||
        (snapshot.limitedIds?.includes(sensor.id) ?? limited.includes(sensor.name)))
      return publish(id,watch,{state:'unavailable'})
    if (!watch.canReadCdr) return publish(id,watch,{state:'ended'})
    if (!legIdentifier(row.callId)) return publish(id,watch,{state:'no-id'})
    watch.ended ??= now
    if (now-watch.ended >= 120000) return publish(id,watch,{state:'timeout'})
    if (now < watch.retryAt) return
    watch.retryAt = now + (now-watch.ended < 12000 ? 2000 : 8000)
    watch.busy = true
    try {
      const candidates = await lookup(row,watch.scopes)
      if (watch.controller.signal.aborted || active.has(id)) return
      if (!candidates.length) return publish(id,watch,{state:'waiting'})
      watch.finished = true
      publish(id,watch,{state:'found',candidates:candidates.slice(0,20),more:candidates.length > 20})
    } catch { publish(id,watch,{state:'database'}) }
    finally { watch.busy = false }
  }

  function observe(snapshot:CallSnapshot) {
    active = snapshot.calls
    const now = Date.now()
    for (const [id,entry] of recent) if (now-entry.seen > 180000) recent.delete(id)
    for (const [id,row] of snapshot.calls) {
      recent.delete(id)
      recent.set(id,{row,seen:now})
    }
    while (recent.size > 4096) recent.delete(recent.keys().next().value!)
    for (const [key,watch] of watches) void update(key,watch,snapshot,now)
  }
  function subscribe(id:string, send:Send, scopes:Visibility[] = [], canReadCdr = true) {
    const key = JSON.stringify([id,scopes,canReadCdr])
    let watch = watches.get(key)
    if (!watch) {
      const saved = recent.get(id)
      const row = active.get(id) ?? (saved && Date.now()-saved.seen <= 180000 ? saved.row : undefined)
      const visible = scopes.length ? liveVisibility(scopes).visible : undefined
      if (visible && (!row || !visible(row))) {
        send(JSON.stringify({channel:'calls.info:'+id,state:'unknown'}))
        return () => {}
      }
      if (watches.size >= 32) {
        send(JSON.stringify({channel:'calls.info:'+id,state:'unavailable'}))
        return () => {}
      }
      watch = {clients:new Set(),controller:new AbortController(),busy:false,retryAt:0,finished:false,
        row,id,scopes,visible,canReadCdr,mask:strictestMask(...scopes)}
      watches.set(key,watch)
    }
    watch.clients.add(send)
    if (watch.last) send(watch.last)
    return () => {
      watch.clients.delete(send)
      if (!watch.clients.size && watches.get(key) === watch) {
        watches.delete(key)
        watch.controller.abort()
      }
    }
  }
  return { observe,subscribe }
}
