import type { CallKey } from './cdrLinks.ts'

export const defaultBatchFormat='{date}_{time}_{caller}_{called}_{id}'
export type BatchCall=CallKey & { caller:string|null, called:string|null, callId:string|null }
export type BatchSettings={revision:number,format:string}

const token=/\{(date|time|caller|called|id|callid)\}/g
const unsafe=/[\p{Cc}\p{Cf}\p{Cs}<>:"/\\|?*]/u
export function validBatchFormat(value:unknown):value is string {
  return typeof value==='string' && value.length>0 && value.length<=160 && value.trim()===value &&
    !unsafe.test(value) && !/[{}]/.test(value.replace(token,'')) && !/^\.+$/.test(value)
}

// Treat SIP data as text only. Never let a header create a directory, drive
// prefix or second substitution. Reserve room for a suffix and the extension.
export function batchWavName(format:string,call:BatchCall,used:Set<string>) {
  if(!validBatchFormat(format)) throw Error('Invalid batch format')
  const values:Record<string,string>={
    date:call.calldate.slice(0,10),time:call.calldate.slice(11).replaceAll(':','-'),
    caller:call.caller??'',called:call.called??'',id:'ID'+call.ID,callid:call.callId??'',
  }
  const expanded=format.replace(token,(_,name:string)=>values[name]!).normalize('NFC')
  const encoder=new TextEncoder()
  let stem='',size=0
  for(const char of expanded) {
    const safe=unsafe.test(char)?'_':char
    size+=encoder.encode(safe).length
    if(size>220) break
    stem+=safe
  }
  stem=stem.replace(/^[. ]+|[. ]+$/g,'') || 'ID'+call.ID
  if(/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(stem)) stem='_'+stem
  let name=stem+'.wav',n=1
  while(used.has(name.toUpperCase())) name=stem+' ('+(++n)+').wav'
  used.add(name.toUpperCase())
  return name
}
