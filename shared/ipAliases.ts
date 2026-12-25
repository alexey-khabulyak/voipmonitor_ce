import { z } from 'zod'

export const aliasLimit = 1000
const legacyHeader = 'name,ip,prefix,port,color'
export const aliasCsvHeader = legacyHeader + ',latitude,longitude'
export const coordinates = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
})
export type Coordinates = z.infer<typeof coordinates>

export function parseCoordinates(lat: string, lon: string) {
  function decimal(value: string) {
    const input = value.trim().replace(',', '.')
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(input) ? Number(input) : NaN
  }
  return coordinates.safeParse({ latitude: decimal(lat), longitude: decimal(lon) })
}

function ipNumber(ip: string) {
  return ip.split('.').reduce((value, part) => value * 256 + Number(part), 0)
}
export function aliasNetwork(ip: string, prefix: number) {
  const block = 2 ** (32 - prefix)
  return Math.floor(ipNumber(ip) / block) * block
}

export const aliasSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M} _.():,+/@#·-]*$/u),
  ip: z.ipv4(),
  prefix: z.int().min(0).max(32),
  port: z.int().min(1).max(65535).nullable(),
  location: coordinates.optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
}).refine(row => row.prefix === 32 || (row.port === null && aliasNetwork(row.ip, row.prefix) === ipNumber(row.ip)))

export type IpAlias = z.infer<typeof aliasSchema>
export type HostLabel = Pick<IpAlias,'name'|'color'>

export function aliasTarget(row: IpAlias) {
  if (row.prefix !== 32) return row.ip + '/' + row.prefix
  return row.port === null ? row.ip : row.ip + ':' + row.port
}

export const aliasesSchema = z.strictObject({
  revision: z.int().positive(),
  rows: z.array(aliasSchema).max(aliasLimit),
}).refine(list => new Set(list.rows.map(aliasTarget)).size === list.rows.length)
export type AliasList = z.infer<typeof aliasesSchema>

export function buildAliasLookup(rows: IpAlias[]) {
  const exact = new Map<string, IpAlias>()
  const ranges = new Map<number, Map<number, IpAlias>>()
  for (const row of rows) {
    if (row.prefix === 32) exact.set(aliasTarget(row), row)
    else {
      if (!ranges.has(row.prefix)) ranges.set(row.prefix, new Map())
      ranges.get(row.prefix)!.set(ipNumber(row.ip), row)
    }
  }
  const masks = [...ranges.keys()].sort((a, b) => b - a)
  return (endpoint: string | null, port?: number | null): IpAlias | undefined => {
    if (!endpoint || !rows.length) return
    const [ip, embedded, extra] = endpoint.split(':')
    if (!ip || extra != null) return
    const byHost = exact.get(port ? ip + ':' + port : endpoint) ?? exact.get(ip)
    if (byHost || !masks.length || !z.ipv4().safeParse(ip).success) return byHost
    if (embedded && !/^\d+$/.test(embedded)) return
    for (const prefix of masks) {
      const match = ranges.get(prefix)!.get(aliasNetwork(ip, prefix))
      if (match) return match
    }
  }
}

// The exchange format permits commas in quoted names. The schema excludes
// quotes, line breaks and spreadsheet formulas in names.
export function exportAliases(rows: IpAlias[]) {
  return '\uFEFF' + [aliasCsvHeader, ...rows.map(row =>
    ['"' + row.name + '"', row.ip, row.prefix, row.port ?? '', row.color, row.location?.latitude ?? '', row.location?.longitude ?? ''].join(','))].join('\r\n') + '\r\n'
}

export function importAliases(csv: string): IpAlias[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/)
  if ((header !== aliasCsvHeader && header !== legacyHeader) || !lines.length || lines.length > aliasLimit) throw new Error('Bad alias CSV')
  return lines.map(line => {
    const match = /^(?:"([^"]+)"|([^,"]+)),([^,]+),(\d{1,2}),(\d{0,5}),(#[\da-fA-F]{6})(?:,([^,]*),([^,]*))?$/.exec(line)
    if (!match || (header === aliasCsvHeader) !== (match[7] !== undefined)) throw new Error('Invalid alias row')
    const point = match[7] || match[8] ? parseCoordinates(match[7]!, match[8]!) : null
    if (point && !point.success) throw new Error('Invalid alias coordinates')
    return aliasSchema.parse({ name: match[1] ?? match[2], ip: match[3], prefix: Number(match[4]),
      port: match[5] ? Number(match[5]) : null, color: match[6], ...(point ? { location: point.data } : {}) })
  })
}
