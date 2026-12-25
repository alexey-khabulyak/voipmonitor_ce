import { isIP } from 'node:net'
import { hostname } from 'node:os'

type Site = { trustedProxy: string, siteHost: string }
type Header = (name: string) => string | null | undefined
const localName = hostname().toLowerCase()

function address(ip: string) {
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7)
  return isIP(ip) ? ip : ''
}

export function clientAddress(peer: string, proxy: string, header: Header) {
  if (!proxy) return address(peer)
  return peer === proxy ? address(header('x-real-ip') || '') : ''
}

// HTTP and WebSocket upgrades must accept the same hosts and trust the same peer.
export function allowedRequest({trustedProxy, siteHost}: Site, peer: string, header: Header, upgrade = false) {
  const host = header('host') || ''
  const origin = header('origin')
  if (!isIP(peer) || (upgrade && !origin)) return false
  if (trustedProxy) {
    return peer === trustedProxy && !!siteHost && host === siteHost &&
      header('x-forwarded-proto') === 'https' && (origin == null || origin === 'https://' + host)
  }
  if (origin != null && origin !== 'http://' + host) return false
  // Restrict DNS names even for same-origin requests to prevent DNS rebinding.
  const match = /^(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(host)
  if (!match || (match[2] && Number(match[2]) > 65535)) return false
  const name = match[1]!.toLowerCase()
  if (name.startsWith('[')) return isIP(name.slice(1,-1)) === 6
  return isIP(name) === 4 || name === 'localhost' || name === localName || name === siteHost
}
