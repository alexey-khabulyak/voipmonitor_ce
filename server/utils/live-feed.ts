import { callUpdate, type CallSnapshot } from './live-calls.ts'
import { liveVisibility } from './visibility.ts'
import { strictestMask, type Visibility, type NumberMask } from '../../shared/visibility.ts'
import { isPublicIp, pointKey, type GeoPlace } from '../../shared/callMap.ts'
import type { LiveCall, LiveMapPair, LiveMapUpdate } from '../../shared/live.ts'
import { maskedNumber } from './number-mask.ts'

type Listener = (payload:string) => void
type Group = { subscribers:Set<Listener>, project:(snapshot:CallSnapshot)=>CallSnapshot, latest?:CallSnapshot, mapOnly:boolean, lastMap?:string }

// Use a new row for masked viewers. The shared Manager snapshot also serves
// unmasked viewers and detail subscriptions, and must retain the original fields.
function maskedCall(row:LiveCall, mask:NumberMask):LiveCall {
  const { id, sensorId, sensor, started, seconds, source, destination, proxies, code, connected } = row
  return { id, sensorId, sensor, started, seconds, source, destination, proxies, code, connected,
    caller:maskedNumber(row.caller,mask), called:maskedNumber(row.called,mask), callId:'' }
}

// Compute both the snapshot and the delta inside the same visibility boundary.
// In particular, never disclose removals, places or sensor names for hidden calls.
function projection(scopes:Visibility[], includeMap:boolean) {
  if (!scopes.length && includeMap) return (snapshot:CallSnapshot) => snapshot
  const { sensor, visible } = liveVisibility(scopes)
  const mask = strictestMask(...scopes)
  return (snapshot:CallSnapshot):CallSnapshot => {
    const sensors = snapshot.status.sensors.filter(s => sensor(s.id))
    const names = (ids:number[] | undefined, fallback:string[]) => sensors
      .filter(s => ids ? ids.includes(s.id) : fallback.includes(s.name)).map(s => s.name)
    const failed = names(snapshot.failedIds, snapshot.status.failed)
    const limited = names(snapshot.limitedIds, snapshot.status.limited)
    const calls:CallSnapshot['calls'] = new Map()
    for (const [id,row] of snapshot.calls) {
      if (!visible(row)) continue
      if (mask) calls.set(id,maskedCall(row,mask))
      else if (!includeMap && (row.sourcePlace || row.destinationPlace)) {
        const { sourcePlace, destinationPlace, ...plain } = row
        calls.set(id,plain)
      } else calls.set(id,row)
    }
    const status = { ...snapshot.status, sensors, failed, limited, available:sensors.length - failed.length }
    if (!includeMap) {
      delete status.database
      return { calls, status }
    }
    return { calls, status, locate:snapshot.locate }
  }
}

// SPY_map is independent of SPY_table. Group visible calls on the server
// so no individual call, IP address or Manager reference reaches a map viewer.
function mapUpdate(snapshot:CallSnapshot):LiveMapUpdate {
  const places = new Map<string,GeoPlace|null>()
  function lookup(ip:string) {
    if (!places.has(ip)) {
      const place = isPublicIp(ip) && snapshot.locate?.(ip)
      places.set(ip,place ? {latitude:place.latitude,longitude:place.longitude,en:place.en,ru:place.ru} : null)
    }
    return places.get(ip) ?? null
  }
  const pairs = new Map<string,LiveMapPair>()
  for (const {source,destination,sensorId} of snapshot.calls.values()) {
    const from = lookup(source), to = lookup(destination)
    const key = [sensorId,from && pointKey(from),to && pointKey(to)].join('|')
    const pair = pairs.get(key)
    if (pair) pair.count++
    else pairs.set(key,{sensor:sensorId,from,to,count:1})
  }
  return { channel:'calls.map', status:snapshot.status, pairs:[...pairs.values()] }
}

export function createCallFeed(read: (signal:AbortSignal) => Promise<CallSnapshot>, period = 2000,
  observe?: (snapshot:CallSnapshot) => void) {
  const groups = new Map<string,Group>()
  let latest: CallSnapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: AbortController | undefined

  async function poll(controller: AbortController) {
    const start = Date.now()
    const result = await read(controller.signal).catch(() => ({
      calls:new Map(), status:{ sensors:[], available:0, failed:[], limited:[] }
    }))
    if (controller.signal.aborted) return
    latest = result
    observe?.(result)
    for (const group of groups.values()) {
      const current = group.project(result)
      let payload:string
      if (group.mapOnly) {
        payload = JSON.stringify(mapUpdate(current))
        if (group.lastMap === payload) continue
        group.lastMap = payload
      } else {
        const update = callUpdate(current,group.latest)
        group.latest = current
        if (!update) continue
        payload = JSON.stringify(update)
      }
      for (const send of group.subscribers) send(payload)
    }
    if (!controller.signal.aborted)
      timer = setTimeout(() => poll(controller), Math.max(100, period - (Date.now() - start)))
  }

  return (send: Listener, scopes:Visibility[] = [], includeMap:boolean | 'only' = true) => {
    const key = JSON.stringify([scopes,includeMap])
    let group = groups.get(key)
    if (!group) {
      const project = projection(scopes,includeMap!==false)
      const mapOnly = includeMap==='only'
      group = { subscribers:new Set(), project, mapOnly }
      if (latest) {
        if (mapOnly) group.lastMap = JSON.stringify(mapUpdate(project(latest)))
        else group.latest = project(latest)
      }
      groups.set(key,group)
    }
    group.subscribers.add(send)
    if (!running) {
      running = new AbortController()
      void poll(running)
    } else if (group.lastMap) send(group.lastMap)
    else if (group.latest) send(JSON.stringify(callUpdate(group.latest)))
    return () => {
      group.subscribers.delete(send)
      if (!group.subscribers.size) groups.delete(key)
      if (groups.size) return
      clearTimeout(timer)
      running?.abort()
      running = undefined
      latest = undefined
    }
  }
}
