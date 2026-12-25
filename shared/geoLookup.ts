import { z } from 'zod'
import { mapNodeLookup, type CallMapData, type GeoPlace } from './callMap.ts'
import type { IpAlias } from './ipAliases.ts'

const endpoint = z.string().transform((value, ctx) => {
  const [address, port, extra] = value.split(':')
  if (!address || !z.ipv4().safeParse(address).success || address === '0.0.0.0' || extra !== undefined ||
      (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid IPv4 endpoint' })
    return z.NEVER
  }
  return { address, port: port ? Number(port) : null }
})

export const geoQuery = z.strictObject({
  addresses: z.string().max(4096).transform(input => input.split(/[\s,]+/).filter(Boolean))
    .pipe(z.array(z.string()).min(1).max(100)).transform(values => [...new Set(values)])
    .pipe(z.array(endpoint)),
})

export function geoLookup(query: z.infer<typeof geoQuery>, aliases: IpAlias[],
                          locate: (address: string) => GeoPlace | undefined, database: string | null): CallMapData {
  const resolve = mapNodeLookup(aliases, locate)
  return { nodes: query.addresses.map(({ address, port }) => resolve(address, port)), routes: [], database }
}
