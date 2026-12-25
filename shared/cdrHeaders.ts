import { parseRules } from './cdrRules.ts'

export const customLabel = 'X-VoipMonitor-Custom1'
export type HeaderOption = { name:string, active?:boolean }

// A disabled field can coexist with a replacement that reads the same SIP header.
export function isDynamicHeader(name:string) {
  const match = /^([^#]+)#(?:(?:[2-9]|10)\.)?(?:[1-9]|10)$/.exec(name)
  return !!match && isFixedHeader(match[1]!) && match[1]!.toLowerCase() !== customLabel.toLowerCase()
}
export function dynamicTable(name:string) {
  if(!isDynamicHeader(name)) throw new RangeError('Invalid dynamic header')
  return 'cdr_next_'+(/#(\d+)\./.exec(name)?.[1]??'1')
}
export function isFixedHeader(name:string) {
  return /^X-[a-z0-9][a-z0-9-]{0,46}$/i.test(name) &&
    !/auth|digest|token|password|passwd|secret|cookie|credential|dtmf|pin|key|session|bearer|signature/i.test(name)
}

// A single filter keeps the name and expression together in templates, links and chips.
// Split only the first colon: the expression itself can contain colons.
export function splitHeaderRule(input:string) {
  const pos = input.indexOf(':')
  return pos < 1 ? { name:'',pattern:'' } : { name:input.slice(0,pos),pattern:input.slice(pos+1) }
}

export function validHeaderRule(input:string) {
  const { name,pattern } = splitHeaderRule(input)
  return (name.toLowerCase() === 'call-id' || isFixedHeader(name) || isDynamicHeader(name)) &&
    pattern.length <= 255 && !!parseRules(pattern)
}
