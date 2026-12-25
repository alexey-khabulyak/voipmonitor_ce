import { allowedRequest, clientAddress } from '../utils/ingress'
import { liveBudget,liveOwner } from '../utils/live-budget.ts'
import { canViewLiveMap, journalAccess, type JournalAccess } from '../../shared/access'
import { defineWebSocketHandler } from 'h3'
import type { Peer } from 'crossws'
import { captureOptions, pcapLifetime, type CaptureEnd, type CaptureFrame } from '../../shared/sniffer'
import { SnifferPcap } from '../utils/sniffer-pcap'
import type { AudioStop, LiveCall } from '../../shared/live'

import type { Visibility } from '../../shared/visibility'
import { endpointVisibility, liveVisibility } from '../utils/visibility'

let current = new Map<string,LiveCall>()

const details = createDetailFeed(async (row,signal,visible) => {
  const ref = liveReference(row)
  const sensor = (await readManagerRegistry()).sensors.find(s => s.enabled && s.id === row.sensorId)
  if (!sensor || !ref) throw new Error('Sensor unavailable')
  const raw = await managerCallInfo(managerEndpoint(sensor),ref,signal)
  return parseLiveInfo(raw,row,visible)
}, async (row,scopes) => {
  const query = liveCdrQuery(row,scopes,await resolveCallIdField(database()))
  return query ? (await query.execute(database())).rows : []
})

const channels = new Map([
  ['sensors.status', subscribeSensors],
])

const poll = sensorPoll<ReturnType<typeof parseLiveCalls>>(0)
const calls = createCallFeed(async signal => {
  const registry = await readManagerRegistry()
  const sensors = registry.sensors.filter(s => s.enabled)
  const [snapshot, reader] = await Promise.all([
    collectCalls(sensors, s => managerText(managerEndpoint(s), 'listcalls', signal), {poll, revision:registry.revision, signal}),
    geoReader()
  ])
  if (reader) {
    snapshot.status.database = reader.metadata.buildEpoch.toISOString().slice(0,10)
    snapshot.locate = ip => geoPlace(reader,ip)
  }
  return snapshot
},2000,snapshot => {
  current = snapshot.calls
  unknown = sensorId => sensorUnknown(snapshot,sensorId)
  for (const session of sessions.values()) {
    if (session.audio && audioOver(session,session.audio)) stopAudio(session,'ended')
  }
  details.observe(snapshot)
})

type Playback = { id:string, sensorId:number, token:string, controller:AbortController, reason?:AudioStop }
type Session = {
  accept:ReturnType<typeof liveBudget>,
  native:import('../../shared/access').Identity
  journals:JournalAccess
  write:ReturnType<typeof createLiveSender>, masked:boolean, scopes?:Visibility[], visible?:(row:LiveCall)=>boolean,
  userId:string, username:string, ip:string, sensor?:number, grants: import('../../shared/access').Permission[],
  release: () => void, valid: () => boolean, capture?:AbortController, pcap?:SnifferPcap, eligible?:string,
  audio?:Playback, subscriptions:Map<string,() => void>, heartbeat:ReturnType<typeof setInterval>, alive:boolean
}

// One missed poll must not end a listening session. A call that is listed
// but no longer visible or connected still stops at once.
let unknown = (_sensorId:number) => false
function audioOver(session:Session,audio:Playback) {
  if (!current.has(audio.id) && unknown(audio.sensorId)) return false
  return !visibleCall(session,audio.id)?.connected
}

function visibleCall(session:Session,id:string) {
  const row = current.get(id)
  return row && (!session.visible || session.visible(row)) ? row : undefined
}

const sessions = new Map<Peer, Session>()
// Retain a bounded number of finished captures only for their original WebSocket.
const finished = new Map<Peer,ReturnType<typeof setTimeout>>()
function expire(peer:Peer) {
  disconnect(peer)
  peer.close(1000)
}
function keepPcap(peer:Peer) {
  finished.set(peer,setTimeout(()=>expire(peer),pcapLifetime*1000))
  if (finished.size>8) expire(finished.keys().next().value!)
}
function disconnect(peer: Peer) {
  const session = sessions.get(peer)
  if (!session) return
  sessions.delete(peer)
  session.release()
  clearTimeout(finished.get(peer))
  finished.delete(peer)
  session.pcap?.release()
  session.capture?.abort()
  stopAudio(session,'stopped')
  clearInterval(session.heartbeat)
  for (const stop of session.subscriptions.values()) stop()
}

function send(peer: Peer, payload: string | Buffer, snapshot=false) {
  const session = sessions.get(peer)
  if (!session) return
  if (!session.valid()) { disconnect(peer); peer.close(4001); return }
  try {
    session.write(payload,!!session.pcap,snapshot)
  } catch {
    disconnect(peer)
    peer.terminate()
  }
}

function stopAudio(session:Session,reason:AudioStop) {
  const audio = session.audio
  if (!audio || audio.controller.signal.aborted) return
  audio.reason = reason
  audio.controller.abort()
  session.audio = undefined
}
async function listen(peer:Peer,session:Session,id:string,token:string) {
  const finish = (stop:AudioStop) => {
    if (sessions.has(peer)) send(peer,JSON.stringify({channel:'calls.audio',token,stop}))
  }
  const row = visibleCall(session,id)
  if (!useRuntimeConfig().trustedProxy || !session.subscriptions.has('calls.info:'+id) ||
      session.eligible !== id || !row?.connected || session.audio) {
    return finish('unavailable')
  }
  if(liveOwner(sessions.values(),session.userId).audio>=2) return finish('busy')
  const playback:Playback = {id,sensorId:row.sensorId,token,controller:new AbortController()}
  session.audio = playback
  let result:AudioStop = 'unavailable'
  try {
    const sensor = (await readManagerRegistry()).sensors.find(s=>s.id===row.sensorId && s.enabled)
    if (!sensor) return
    result = await streamLiveAudio(managerEndpoint(sensor),row,session.ip,playback.controller.signal,pcm=>{
      if (session.audio !== playback) return
      if (audioOver(session,playback)) return stopAudio(session,'ended')
      send(peer,JSON.stringify({channel:'calls.audio',token,pcm:pcm.toString('base64')}))
    },session.visible)
  } catch { result = 'unavailable' }
  finally {
    if (session.audio === playback) session.audio = undefined
    const reason = playback.reason ?? result
    finish(reason)
  }
}

async function startCapture(peer:Peer, session:Session, raw:string) {
  const { ip } = session
  const emit = (frame:CaptureFrame) => {
    if (sessions.has(peer)) send(peer, JSON.stringify(frame))
  }
  let options
  try { options = captureOptions.parse(JSON.parse(raw)) } catch {
    emit({state:'done',reason:'denied'})
    return
  }
  const policy = session.scopes?.length ? endpointVisibility(session.scopes) : undefined
  if (!useRuntimeConfig().trustedProxy ||
      (policy && !policy.sensor(options.sensor)) || (session.masked && (!policy?.numberMask || options.number))) {
    emit({state:'done',reason:'denied'})
    return
  }
  const controller = new AbortController()
  if(liveOwner(sessions.values(),session.userId).captures) return emit({state:'done',reason:'busy'})
  session.capture = controller
  session.sensor = options.sensor
  const archive = session.pcap = new SnifferPcap(!session.masked && session.grants.includes('pcap'))
  let auditStarted=false
  let reason:CaptureEnd = 'error'
  console.info('SIP capture start',ip,options.sensor,options.seconds)
  try {
    await recordNativeActivity(database(),session.native,{activity:93})
    auditStarted=true
    reason = await captureSip(options,controller.signal,emit,archive,policy)
  } catch { reason = 'error' }
  finally {
    if(auditStarted) {
      try { await recordNativeActivity(database(),session.native,{activity:94}) }
      catch { console.error('VoIPmonitor capture stop audit unavailable') }
    }
    console.info('SIP capture end',ip,options.sensor,reason)
    session.capture = undefined
    if (sessions.has(peer) && !session.masked && session.grants.includes('pcap') && archive.count) keepPcap(peer)
    else session.pcap=undefined
    emit({state:'done',reason})
  }
}

function socketCookie(headers:Headers) {
  const prefix=authCookie()+'='
  return (headers.get('cookie')??'').split(';').map(part=>part.trim()).find(part=>part.startsWith(prefix))?.slice(prefix.length) ?? ''
}
function socketExternal(headers:Headers, client:string) {
  return externalUser(useRuntimeConfig().trustedProxy,client,headers.get('x-voipmonitor-sso') ?? undefined)
}

export default defineWebSocketHandler({
  // Upgrades bypass Nitro's HTTP middleware. Verify the origin and socket peer separately.
  async upgrade(request) {
    const config = useRuntimeConfig()
    const h = request.headers
    // CrossWS's Node adapter wraps IncomingMessage before a Peer exists.
    const peer = (request as { _req?: import('node:http').IncomingMessage })._req?.socket.remoteAddress || ''
    const ok = allowedRequest(config,peer,name=>h.get(name),true)
    if (!ok || foreignFetch(h.get('sec-fetch-site')) || new URL(request.url).pathname !== '/api/live')
      return new Response('Forbidden', { status:403 })
    try {
      const ip = clientAddress(peer,config.trustedProxy,name=>h.get(name))
      if (!ip || !await identities.refresh(socketCookie(h),ip,socketExternal(h,ip)))
        return new Response('Unauthorized',{status:401})
    } catch { return new Response('Service unavailable',{status:503}) }
  },
  open(peer) {
    const { trustedProxy } = useRuntimeConfig()
    const ip = clientAddress(peer.remoteAddress ?? '', trustedProxy, name=>peer.request.headers.get(name))
    if (!ip) {
      peer.close(1008)
      return
    }
    const cookie = socketCookie(peer.request.headers)
    const identity = identities.identify(cookie)
    // A temporary verification outage must stop streaming without forcing
    // the browser to discard the session and reload the entire application.
    const closeCode=()=>identities.suspended(cookie) ? 1013 : 4001
    if (!identity) { peer.close(closeCode()); return }
    const owner=liveOwner(sessions.values(),identity.id)
    if(owner.sockets>=8) { peer.close(1013); return }
    const valid = () => identities.identify(cookie)?.id === identity.id
    const release = identities.watch(() => {
      if (!valid()) { disconnect(peer); peer.close(closeCode()) }
    })
    const heartbeat = setInterval(() => {
      const session = sessions.get(peer)
      if (session) {
        void identities.refresh(cookie,ip,socketExternal(peer.request.headers,ip)).then(current=>{
          if (!current && sessions.has(peer)) { disconnect(peer); peer.close(4001) }
        }).catch(()=>{ if(sessions.has(peer)) { disconnect(peer); peer.close(closeCode()) } })
      }
      if (session && !session.valid()) { disconnect(peer); peer.close(4001); return }
      if (!session?.alive || (!session.subscriptions.size && !session.capture && !session.pcap)) {
        disconnect(peer)
        peer.terminate()
        return
      }
      session.alive = false
      send(peer,'ping')
    },15000)
    sessions.set(peer,{ accept:owner.accept??liveBudget(),native:identity,
      journals:journalAccess(identity), write:createLiveSender(peer), userId: identity.id, username: identity.name,
      masked:!!identity.numberMask, scopes:identity.scopes, visible:identity.scopes?.length ? liveVisibility(identity.scopes).visible : undefined,
      ip, grants:identity.grants, release, valid, subscriptions:new Map(), heartbeat, alive:true })
  },
  message(peer,message) {
    const session = sessions.get(peer)
    if (!session) return
    const input = message.text()
    if(!session.accept(input)) { disconnect(peer); peer.close(1008); return }
    const right = socketRight(input)
    const missingRight = input === 'subscribe calls.map'
      ? !canViewLiveMap(session.native)
      : right && !session.grants.includes(right)
    const maskedRequest = session.masked && (right === 'pcap' || right === 'listen')
    if (!session.valid() || maskedRequest || missingRight) {
      disconnect(peer)
      peer.close(4001)
      return
    }
    if (input === 'subscribe auth.session') {
      session.subscriptions.set('auth.session', () => {})
      const idleMs=identities.idleMs(socketCookie(peer.request.headers))
      send(peer, JSON.stringify({ channel: 'auth.session', id: session.userId, idleMs }))
      return
    }
    if (input === 'unsubscribe auth.session') { session.subscriptions.delete('auth.session'); return }
    if (input === 'activity' &&  session.subscriptions.has('auth.session')) {
      const token=socketCookie(peer.request.headers)
      if (!identities.activity(token,session.ip)) return
      const update=JSON.stringify({ channel:'auth.session',id:session.userId,idleMs:identities.idleMs(token) })
      // Only tabs sharing this exact authenticated session share a deadline.
      for (const [tab,state] of sessions) {
        if (state.userId===session.userId && state.subscriptions.has('auth.session') &&
            socketCookie(tab.request.headers)===token) send(tab,update)
      }
      return
    }
    if (input === 'pong') { session.alive = true; return }
    if (input === 'pcap' && session.pcap) {
      if (!useRuntimeConfig().trustedProxy || !session.pcap.count ||
          (peer.websocket.bufferedAmount ?? 0)>1024*1024) {
        send(peer,JSON.stringify({state:'pcap-error'}))
        return
      }
      const file = session.pcap.file()
      if (file) {
        console.info('SIP capture PCAP',session.ip,session.pcap.count,file.length)
        send(peer,file)
      }
      return
    }
    // A capture can end on its own just before the stop request arrives.
    // The late request must not close the session and discard the retained PCAP.
    if (input === 'halt') { session.capture?.abort(); return }
    if (session.capture || session.pcap) { disconnect(peer); peer.close(1008); return }
    if (!session.subscriptions.size && input.startsWith('sniff ') && input.length <= 512) {
      void startCapture(peer,session,input.slice(6))
      return
    }
    const start = /^listen ((?:0|[1-9]\d{0,4})-[0-9a-f]{24}) ([0-9a-f]{16})$/.exec(input)
    if (start) { void listen(peer,session,start[1]!,start[2]!); return }
    const stop = /^stop ([0-9a-f]{16})$/.exec(input)
    if (stop) {
      if (session.audio?.token === stop[1]) stopAudio(session,'stopped')
      return
    }
    const subscriptions = session.subscriptions
    const match = /^(subscribe|unsubscribe) (alerts\.status|sensors\.status|messages\.history|registrations\.active|cdr\.history|calls\.map|calls\.active|calls\.info:((?:0|[1-9]\d{0,4})-[0-9a-f]{24}))$/.exec(input)
    const name = match?.[2], id = match?.[3]
    type Listener = (payload:string) => void
    const subscribe = id ? (send:Listener) => details.subscribe(id,send,session.scopes,session.grants.includes('calls'))
      : name === 'cdr.history' ? (send:Listener) => subscribeCdr(send,session.scopes)
      : name === 'registrations.active' ? (send:Listener) => subscribeRegistrations(send,session.scopes)
      : name === 'messages.history' ? (send:Listener) => subscribeHistory(send,session.scopes,session.journals)
      : name === 'calls.map' ? (send:Listener) => calls(send,session.scopes,'only')
      : name === 'calls.active' ? (send:Listener) => calls(send,session.scopes,canViewLiveMap(session.native)) : channels.get(name ?? '')
    if (!match || !name || !subscribe || (id && match[1] === 'subscribe' &&
        (!subscriptions.has('calls.active') || (!subscriptions.has(name) && [...subscriptions.keys()].some(key=>key.startsWith('calls.info:')))))) {
      disconnect(peer)
      peer.close(1008)
      return
    }
    if (match[1] === 'unsubscribe') {
      if (name==='calls.active' || session.eligible===id) session.eligible=undefined
      if (name==='calls.active' || session.audio?.id===id) stopAudio(session,'stopped')
      if (name==='calls.active') {
        for (const [channel,stop] of subscriptions) if (channel.startsWith('calls.info:')) {
          stop()
          subscriptions.delete(channel)
        }
      }
      subscriptions.get(name)?.()
      subscriptions.delete(name)
    } else if (!subscriptions.has(name)) {
      let snapshot = name === 'calls.active' || name === 'calls.map'
      const stop = subscribe(payload => {
        if (id) {
          const info = JSON.parse(payload)
          session.eligible = !session.masked && visibleCall(session,id) && (info.audio === 'PCMA' || info.audio === 'PCMU') ? id : undefined
          if (!session.eligible && session.audio?.id === id)
            stopAudio(session,info.audio === 'ended' ? 'ended' : info.audio === 'unsupported' ? 'unsupported' : 'unavailable')
        }
        send(peer,payload,snapshot)
        snapshot = false
      })
      if (sessions.has(peer)) subscriptions.set(name,stop)
      else stop()
    }
  },
  close: disconnect,
  error: disconnect
})
