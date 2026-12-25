import { nativeAliasDirectory } from './native-aliases.ts'
import { aliasNetwork } from '../../shared/ipAliases.ts'
import type { NativeAliasRow } from '../../shared/nativeAliases.ts'
import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import type { Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { AliasList } from '../../shared/ipAliases.ts'

// A view without a sensor ID cannot safely choose sensor-specific names.
export function globalHostRows(rows:NativeAliasRow[]):AliasList['rows'] {
  return rows.flatMap(({name,ip,mask,port,color,sensors,supported})=>{
    const prefix=mask||32
    if(!supported || sensors.length || (prefix!==32 && port)) return []
    const net=aliasNetwork(ip,prefix)
    const address=[24,16,8,0].map(n=>(net>>>n)&255).join('.')
    return [{name,ip:address,prefix,port,color}]
  })
}

export async function visibleAliases(db:Kysely<Schema>,actor:ServerIdentity):Promise<AliasList> {
  if(!actor.pending && unrestrictedAccount(actor) && actor.grants.includes('aliases')) {
    const directory=await nativeAliasDirectory(db,actor)
    return {revision:1,rows:globalHostRows(directory.rows)}
  }
  return {revision:1,rows:[]}
}
