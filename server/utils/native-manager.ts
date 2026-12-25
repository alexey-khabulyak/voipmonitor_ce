import { randomBytes } from 'node:crypto'
import { sql, type Kysely, type Transaction } from 'kysely'
import { lookup } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import type { Endpoint } from './manager.ts'
import { z } from 'zod'
import type { Schema } from './db.ts'

// Reject URL syntax and ambiguous numeric shortcuts (127.1, hex, octal).
export const managerHost=z.string().max(253).refine(host=>isIPv4(host) ||
  (!/^(?:0x[a-f0-9]+|\d+)(?:\.(?:0x[a-f0-9]+|\d+))*$/i.test(host) &&
    host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))))
const address=z.object({host:managerHost,port:z.int().min(1).max(65535)})
const secret=z.base64().refine(v=>Buffer.from(v,'base64').length===16)
const stored=z.strictObject({key:z.base64(),iv:secret})
type Pair={key:string,iv:string}

function unavailable():never {throw Error('Manager credentials unavailable')}

export function managerPair(rows:{content:unknown}[]):Pair|undefined {
  if(!rows.length) return
  const content=rows[0]?.content
  if(rows.length!==1 || typeof content!=='string' || content.length>512) unavailable()
  try {
    const pair=stored.parse(JSON.parse(content))
    const key=Buffer.from(pair.key,'base64')
    if(key.length===16 || key.length===32)
      return {key:key.subarray(0,16).toString('base64'),iv:pair.iv}
  } catch { /* Never include JSON or validation details in errors. */ }
  unavailable()
}

export async function nativeManagerPair(db:Kysely<Schema>,lock=false) {
  const {rows}=await sql<{content:string}>`select left(content,513) content from ${sql.table('system')}
    where type='manager_key' limit 2 ${lock?sql`lock in share mode`:sql``}`.execute(db)
    .catch(unavailable)
  return managerPair(rows)
}

// Only an explicit sensor save can initialize the shared key. The caller
// holds the registry lock and the key lookup locks the gap until commit.
export async function ensureManagerPair(trx:Transaction<Schema>) {
  if(await nativeManagerPair(trx,true)) return
  const content=JSON.stringify({key:randomBytes(32).toString('base64'),iv:randomBytes(16).toString('base64')})
  await sql`insert into ${sql.table('system')} (type,content) values ('manager_key',${content})`.execute(trx)
    .catch(unavailable)
}

// Collapse simultaneous polls, including repeated live audio reads. A failed
// lookup is never cached or silently retried with a different key.
export function managerKeyReader(read:()=>Promise<Pair|undefined>,now=Date.now) {
  let pending:Promise<Pair|undefined>|undefined,until=0
  return ()=>{
    if(!pending || now()>=until) {
      until=Infinity
      pending=read().then(value=>{until=value?now()+5000:0;return value},error=>{pending=undefined;throw error})
    }
    return pending
  }
}

// Use one resolved IPv4 for all spool requests and for the RTP worker.
export async function mediaEndpoint(endpoint:Endpoint):Promise<Endpoint> {
  if(isIPv4(endpoint.host)) return endpoint
  const {address}=await lookup(endpoint.host,{family:4})
  return {...endpoint,host:address}
}

// Callers supply a server-side registry entry. Never put secrets into status snapshots.
export function configuredManager(item:{host:string,port:number,enabled?:boolean},read:()=>Promise<Pair|undefined>):Endpoint {
  if(item.enabled===false) throw Error('Disabled sensor')
  const {host,port}=address.parse(item)
  return {host,port,credentials:async()=>await read() ?? unavailable()}
}
