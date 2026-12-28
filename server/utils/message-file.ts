import { sensorMs } from './sensor-clock.ts'
import { validCallDate } from '../../shared/callDate.ts'
import { parseSipCapture, sipParties } from './sip-flow.ts'
import type { StoredMessage } from './message-query.ts'

// VoIPmonitor truncates whole seconds but rounds DATETIME(3) to the
// nearest millisecond. Compare at the stored precision, including a carry.
function messageTimeMatches(time:string, micros:number) {
  if (!validCallDate(time) || !Number.isSafeInteger(micros)) return false
  const seconds=sensorMs(time.slice(0,19))/1000
  const fraction=time.slice(20)
  if (!fraction) return Math.floor(micros/1e6)===seconds
  const unit=10**(6-fraction.length)
  return Math.round(micros/unit)===seconds*10**fraction.length+Number(fraction)
}

// A sensor filename is not a unique identifier, especially after replacing punctuation.
export function matchMessageFile(data:Buffer,row:StoredMessage,scoped=false) {
  const flow=parseSipCapture(data,{strict:scoped})
  const first=flow?.messages[0]
  if (!flow || !first || flow.limited || flow.skipped || flow.partial || first.code!==null ||
      !row.source || !row.destination || !row.reference) return
  const source=row.source+(row.sport ? ':'+row.sport : '')
  const destination=row.destination+(row.dport ? ':'+row.dport : '')
  const address=(value:string,port:number|null)=>port ? value : value.split(':')[0]
  const text=row.method==='MESSAGE'
  if (text ? !messageTimeMatches(row.time,first.time)
           : first.time!==Number(row.micros)) return
  let callId=''
  for (const packet of flow.messages) {
    const id=/^(?:Call-ID|i):[ \t]*(.*)$/im.exec(packet.headers)?.[1]?.trim()
    if (!id || (callId && id!==callId) || packet.method!==row.method ||
        (!text && (id!==row.reference || packet.cseq!==String(row.cseq)))) return
    if (scoped) {
      // A file can contain multiple requests, including MESSAGEs sharing a
      // sanitised filename. Verify every request and response against the row.
      const parties=sipParties(packet)
      if (!parties || packet.cseq!==first.cseq || parties.caller!==(row.caller??'') ||
          parties.called!==(row.called??'')) return
    }
    callId=id
    const [a,b]=packet.code===null ? [packet.from,packet.to] : [packet.to,packet.from]
    if (address(a,row.sport)!==source || address(b,row.dport)!==destination) return
  }
  if (text && callId.replace(/[^A-Za-z0-9:@.-]/g,'_')!==row.reference && callId!==row.reference) return
  return flow.messages.map(({headers,body,time,from,to,transport})=>({headers,body,time,from,to,transport}))
}
