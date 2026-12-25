import { parseRules } from './cdrRules.ts'
import { splitHeaderRule } from './cdrHeaders.ts'

// These are the parsed fields already returned by the two history queries, never a raw SIP packet.
export const messageHeaders = [
  { name:'Call-ID', label:'Call-ID', transactionsOnly:true },
  { name:'CSeq', label:'CSeq', transactionsOnly:true },
  { name:'From.user', label:'From · номер A', transactionsOnly:false },
  { name:'From.domain', label:'From · домен A', transactionsOnly:false },
  { name:'To.user', label:'To · номер B', transactionsOnly:false },
  { name:'To.domain', label:'To · домен B', transactionsOnly:false },
] as const

export function messageHeaderRule(value:string) {
  if (value.length > 267 || /[\p{Cc}]/u.test(value)) return
  const { name,pattern } = splitHeaderRule(value)
  const header = messageHeaders.find(h => h.name.toLowerCase() === name.toLowerCase())
  if (header && pattern.length <= 255 && parseRules(pattern)) return { ...header, pattern }
}

export function messageHeaderFragment(rule:string) {
  return rule ? '#header=' + encodeURIComponent(rule) : ''
}

export function readMessageHeader(hash:string) {
  if (!hash.startsWith('#header=') || hash.length > 2500) return
  try { return messageHeaderRule(decodeURIComponent(hash.slice(8))) } catch { return }
}
