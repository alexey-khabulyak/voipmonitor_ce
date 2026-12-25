import { isIP } from 'node:net'
import { readFileSync } from 'node:fs'

// Keep the installer and every application pool on the same authentication policy.
export function mysqlTransport(host:string,caFile:string,mode?:string,allowKey?:string|boolean) {
  const ssl=mysqlTls(host,caFile,mode)
  return {
    ssl,
    allowPublicKeyRetrieval:ssl===undefined && (allowKey===true || allowKey==='true'),
  }
}

// mysql2 only checks the server name when a DNS name is supplied.
export function mysqlTls(host:string,caFile:string,mode='disabled') {
  if(mode==='disabled') return undefined
  if(mode==='verify-ca') return { ca:readFileSync(caFile), rejectUnauthorized:true }
  if(mode!=='verify-identity' && mode!=='system') throw new Error('Invalid NUXT_DB_TLS mode')
  if(!host || isIP(host) || host.trim()!==host) throw new Error('MySQL TLS identity verification requires a DNS name')
  return { ...(mode==='verify-identity' ? {ca:readFileSync(caFile)} : {}),
    rejectUnauthorized:true, verifyIdentity:true }
}
