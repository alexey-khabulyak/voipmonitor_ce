import type { JournalUpdate, SessionUpdate, AudioFrame, LiveMapUpdate, LiveUpdate, LiveDetail, LiveFrame, DetailChannel } from '#shared/live'
import type { HistoryUpdate } from '#shared/messages'
import type { SensorUpdate } from '#shared/sensor-status'

export const changingIdentity = ref(false)

// An expired session must not be kept open by the optional close prompt.
export function reloadSession() {
  if (changingIdentity.value) return
  changingIdentity.value=true
  location.reload()
}

type Listener = (message: LiveFrame | null) => void
const channels = new Map<string, Set<Listener>>()
let socket: WebSocket | undefined
let retry: ReturnType<typeof setTimeout> | undefined
let watchdog: ReturnType<typeof setTimeout> | undefined
let delay = 1000
let audio: { token:string, receive:(frame:AudioFrame)=>void } | undefined

// The server owns the deadline. Background subscriptions, network retries and
// pongs must never count as operator input. Keep a local cutoff if offline.
export function useSessionIdle() {
  let timer:ReturnType<typeof setTimeout>|undefined
  let deadline=0, lastSignal=-Infinity
  function check() {
    if (deadline && Date.now()>=deadline) reloadSession()
  }
  function signal(event:Event) {
    if (!deadline || !event.isTrusted || document.hidden || changingIdentity.value ||
        socket?.readyState!==WebSocket.OPEN || performance.now()-lastSignal<2000) return
    if (Date.now()>=deadline) { check(); return }
    lastSignal=performance.now()
    socket.send('activity')
  }
  const events=['pointerdown','keydown','wheel','touchstart']
  function dispose() {
    deadline=0
    clearTimeout(timer)
    for (const name of events) window.removeEventListener(name,signal,true)
    document.removeEventListener('visibilitychange',check)
    window.removeEventListener('pageshow',check)
  }
  onBeforeUnmount(dispose)
  return (ms?:number)=>{
    if (ms===undefined) { dispose(); return }
    if (!deadline) {
      for (const name of events) window.addEventListener(name,signal,{capture:true,passive:true})
      document.addEventListener('visibilitychange',check)
      window.addEventListener('pageshow',check)
    }
    clearTimeout(timer)
    deadline=Date.now()+ms
    timer=setTimeout(check,ms+25)
  }
}

// Playback is a single explicit action, never restored with the channel subscriptions.
export function requestLiveAudio(id:string, receive:(frame:AudioFrame)=>void) {
  const ws = socket
  if (audio || ws?.readyState !== WebSocket.OPEN || !channels.has('calls.info:'+id))
    throw new Error('No active call subscription')
  const token = Array.from(crypto.getRandomValues(new Uint8Array(8)),n=>n.toString(16).padStart(2,'0')).join('')
  ws.send('listen '+id+' '+token)
  audio = {token,receive}
  return () => {
    if (audio?.token !== token) return
    audio = undefined
    if (ws.readyState === WebSocket.OPEN) ws.send('stop '+token)
  }
}

function reset() {
  clearTimeout(retry)
  clearTimeout(watchdog)
  if (audio) {
    const {token,receive} = audio
    audio = undefined
    receive({channel:'calls.audio',token,stop:'unavailable'})
  }
  const old = socket
  socket = undefined
  old?.close()
}
function reconnect() {
  reset()
  if (!channels.size) return
  for (const listeners of channels.values()) for (const listener of listeners) listener(null)
  retry = setTimeout(connect,delay)
  delay = Math.min(delay * 2,15000)
}
function watchSocket() {
  clearTimeout(watchdog)
  watchdog = setTimeout(reconnect,35000)
}
function connect() {
  if (!channels.size || socket) return
  let ws: WebSocket
  try {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live')
  } catch { reconnect(); return }
  socket = ws
  watchSocket()
  ws.onopen = () => {
    if (socket === ws) for (const channel of channels.keys()) ws.send('subscribe ' + channel)
  }
  ws.onmessage = event => {
    if (socket !== ws) return
    watchSocket()
    if (event.data === 'ping') { ws.send('pong'); return }
    let update: LiveFrame | AudioFrame
    try { update = JSON.parse(event.data) } catch { reconnect(); return }
    delay = 1000
    if (update.channel === 'calls.audio') {
      if (audio && audio.token === update.token) audio.receive(update)
      return
    }
    for (const listener of channels.get(update.channel) ?? []) listener(update)
  }
  ws.onclose = event => {
    if (socket !== ws) return
    if (event.code === 4001 && !changingIdentity.value) { reloadSession(); return }
    reconnect()
  }
}

export function useLiveChannel(channel:'calls.map', enabled:Ref<boolean>, listener:(data:LiveMapUpdate | null) => void):void
export function useLiveChannel(channel:'calls.active', enabled:Ref<boolean>, listener:(data:LiveUpdate | null) => void):void
export function useLiveChannel(channel:DetailChannel, enabled:Ref<boolean>, listener:(data:LiveDetail | null) => void):void
export function useLiveChannel(channel:JournalUpdate['channel'], enabled:Ref<boolean>, listener:(data:JournalUpdate | null) => void):void
export function useLiveChannel(channel:'messages.history', enabled:Ref<boolean>, listener:(data:HistoryUpdate | null) => void):void
export function useLiveChannel(channel:'sensors.status', enabled:Ref<boolean>, listener:(data:SensorUpdate | null) => void):void
export function useLiveChannel(channel:'auth.session', enabled:Ref<boolean>, listener:(data:SessionUpdate | null) => void):void
export function useLiveChannel(channel:LiveFrame['channel'], enabled:Ref<boolean>, callback:((data:LiveMapUpdate | null) => void) | ((data:SessionUpdate | null) => void) | ((data:SensorUpdate | null) => void) | ((data:JournalUpdate | null) => void) | ((data:HistoryUpdate | null) => void) | ((data:LiveUpdate | null) => void) | ((data:LiveDetail | null) => void)) {
  const listener:Listener = update => {
    if (!update || update.channel === channel) (callback as Listener)(update)
  }
  onMounted(() => {
    watch(enabled, (active,_,cleanup) => {
      if (!active) return
      let listeners = channels.get(channel)
      if (!listeners) {
        listeners = new Set()
        channels.set(channel,listeners)
        if (socket?.readyState === WebSocket.OPEN) socket.send('subscribe ' + channel)
      }
      listeners.add(listener)
      if (!socket) connect()
      cleanup(() => {
        listeners.delete(listener)
        if (listeners.size) return
        channels.delete(channel)
        if (!channels.size) { reset(); delay = 1000 }
        else if (socket?.readyState === WebSocket.OPEN) socket.send('unsubscribe ' + channel)
      })
    }, { immediate:true, flush:'sync' })
  })
}
