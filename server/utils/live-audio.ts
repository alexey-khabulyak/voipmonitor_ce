import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LiveCall, AudioStop, LiveCodec } from '../../shared/live.ts'
import { liveReference } from './live-calls.ts'
import { parseLiveInfo } from './live-details.ts'
import { managerCallInfo, managerAudio, type Endpoint } from './manager.ts'

export function audioChunk(data:Buffer):Buffer | AudioStop | null {
  if (data.length && data.length % 800 === 0) return data
  const message = data.toString('utf8')
  if (message === 'information: wait for data') return null
  return message === 'error: call not found' ? 'ended' : 'unavailable'
}

type AudioCommand = (action:'listen' | 'readaudio' | 'listen_stop',signal?:AbortSignal)=>Promise<Buffer>
export async function playSensorStream(command:AudioCommand, verify:()=>Promise<LiveCodec | undefined>,
  write:(data:Buffer)=>void, signal:AbortSignal, period=200):Promise<AudioStop> {
  const codec = await verify()
  if (codec !== 'PCMA' && codec !== 'PCMU')
    return codec === 'unsupported' || codec === 'ended' ? codec : 'unavailable'
  if (signal.aborted) return 'stopped'
  try {
    // Let the start command finish before sending stop, even on a fast double click.
    const answer = (await command('listen')).toString('utf8')
    if (answer === 'liveaudio is disabled') return 'disabled'
    if (answer !== 'success' && answer !== 'call already listening') return 'unavailable'
    if (signal.aborted) return 'stopped'
    // No bytes are released until the Manager reference has been checked again.
    if (await verify() !== codec) return 'ended'
    let last = Date.now()
    while (!signal.aborted) {
      await sleep(period,undefined,{signal})
      const chunk = audioChunk(await command('readaudio',signal))
      if (signal.aborted) break
      if (typeof chunk === 'string') return chunk
      if (chunk) {
        last = Date.now()
        write(chunk)
      } else if (Date.now()-last > 8000) return 'silent'
    }
    return 'stopped'
  } finally {
    try { await command('listen_stop') }
    catch {
      // The stop command is idempotent and specific to the random listener ID.
      // A second failure must not replace the reason the stream ended.
      await command('listen_stop').catch(() => {})
    }
  }
}

let streams = 0
export async function streamLiveAudio(endpoint:Endpoint, row:LiveCall, ip:string, signal:AbortSignal,
  write:(data:Buffer)=>void, visible?: (row:LiveCall) => boolean):Promise<AudioStop> {
  const reference = liveReference(row)
  if (!reference || !row.connected) return 'unavailable'
  if (streams >= 16) return 'busy'
  const client = randomBytes(8).toString('hex')
  const audit = (event:string) => console.info('live-audio',JSON.stringify({
    event, ip, sensor:row.sensorId, leg:row.id, started:row.started, at:Date.now()
  }))
  const verify = async () => {
    const raw = await managerCallInfo(endpoint,reference,signal)
    return parseLiveInfo(raw,row,visible).audio
  }
  streams++
  let result:AudioStop = 'unavailable'
  try {
    audit('request')
    let started = false
    result = await playSensorStream((action,abort)=>managerAudio(endpoint,action,reference,client,abort),
      verify, chunk=>{
        if (!started) { audit('start'); started = true }
        write(chunk)
      },signal)
  } catch {
    if (signal.aborted) result = 'stopped'
  } finally {
    streams--
    audit('stop:'+result)
  }
  return result
}
