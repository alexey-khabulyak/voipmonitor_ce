import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import type { SipFlow } from '../../shared/sipFlow.ts'

export type ShareOptions = { validDays:number, anonIps:boolean, rtp:boolean }
export function mayShare(actor: ServerIdentity | null | undefined) {
  return !!actor && !!actor.id && !actor.pending && unrestrictedAccount(actor) &&
    (['calls','details','share','sip'] as const).every(p=>actor.grants.includes(p))
}

export function sharedFlow(flow:SipFlow,anon:boolean) {
  const hosts=new Map<string,number>()
  function address(value:string) {
    if (!anon) return value
    const host=value.split(':')[0]!
    if (!hosts.has(host)) hosts.set(host,hosts.size+1)
    return 'IP '+hosts.get(host)
  }
  // Exclude free text, URIs, headers and bodies, including status reason phrases.
  return { incomplete: !!(flow.skipped || flow.partial || flow.limited), messages: flow.messages.map(m=>({
    time:m.time, from:address(m.from), to:address(m.to), transport:m.transport, code:m.code,
    method:/^[A-Z]{2,20}$/.test(m.method) ? m.method : 'SIP',
  })) }
}
