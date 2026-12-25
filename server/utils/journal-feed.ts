import { sensorSql } from './sensor-clock.ts'
import { createHmac, randomBytes } from 'node:crypto'
import type { Visibility } from '../../shared/visibility.ts'

// Only the live change detector uses a rolling UTC window. The actual
// journal query still uses the complete requested time range.
export function revisionStart(now: number) {
  const day = 86400000
  return sensorSql(Math.floor(now / day) * day - 2 * day)
}

type Send = (payload:string) => void
type Watch = { listeners:Set<Send>, timer?:ReturnType<typeof setTimeout>, version?:string }

// Each distinct set of access rules has its own baseline. Never invalidate a
// restricted browser's page on the strength of someone else's transaction.
export function createRevisionFeed(channel:string,read:(scopes:Visibility[])=>Promise<string>,period=5000) {
  const watches=new Map<string,Watch>()
  const payload=(version:string)=>JSON.stringify({channel,available:version!=='',
    revision:version || undefined})

  async function check(watch:Watch,scopes:Visibility[]) {
    const next=await read(scopes).then(version=>version ? historyDigest(version) : '').catch(()=>'')
    if (!watch.listeners.size) return
    if (watch.version!==next) {
      watch.version=next
      const frame=payload(next)
      for (const send of watch.listeners) send(frame)
    }
    if (watch.listeners.size) watch.timer=setTimeout(()=>check(watch,scopes),period)
  }
  return (send:Send,scopes:Visibility[]=[])=>{
    const key=JSON.stringify(scopes)
    const watch:Watch=watches.get(key) ?? {listeners:new Set()}
    watch.listeners.add(send)
    if (!watches.has(key)) {
      watches.set(key,watch)
      void check(watch,scopes)
    } else if (watch.version!==undefined) send(payload(watch.version))
    return ()=>{
      watch.listeners.delete(send)
      if (!watch.listeners.size && watches.get(key)===watch) {
        clearTimeout(watch.timer)
        watches.delete(key)
      }
    }
  }
}

// Opaque even for small, sequential IDs. HTTP and WSS share this process key.
const secret=randomBytes(32)
export function historyDigest(ids:string) {
  return createHmac('sha256',secret).update(ids).digest('hex')
}
