import { createHash, randomUUID } from 'node:crypto'
import type { CallKey } from '../../shared/cdrLinks.ts'

// A ticket only suppresses duplicate audit rows, never the ordinary checks
// on each download. Each file in the recorded batch can use it exactly once.
type Batch={session:string,activity:1|2,keys:Set<string>,timer:NodeJS.Timeout}
const batches=new Map<string,Batch>()
const fingerprint=(session:string)=>createHash('sha256').update(session).digest('hex')

export function issueAuditBatch(session:string,activity:1|2,keys:CallKey[]) {
  const token=randomUUID()
  const timer=setTimeout(()=>batches.delete(token),15*60*1000)
  timer.unref()
  batches.set(token,{session:fingerprint(session),activity,timer,keys:new Set(keys.map(k=>k.ID+'/'+k.calldate))})
  if(batches.size>64) discard(batches.keys().next().value!)
  return token
}

function discard(token:string) {
  clearTimeout(batches.get(token)?.timer)
  batches.delete(token)
}
export function takeAuditBatch(token:string,session:string,activity:1|2,id:string,date:string) {
  const batch=batches.get(token)
  if(!batch || batch.session!==fingerprint(session) || activity!==batch.activity || !batch.keys.delete(id+'/'+date)) return false
  if(!batch.keys.size) discard(token)
  return true
}
