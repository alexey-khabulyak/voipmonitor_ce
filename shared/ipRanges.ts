export interface IpRange { size: number, source: number, base: number, span: number }

export function ipNumber(ip: string) {
  return ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
}
export function dotted(value: number) {
  return [24,16,8,0].map(bits => (value >>> bits) & 255).join('.')
}

// Receives the server's longest-prefix-first snapshot for a single export.
export function rangeLookup(ranges: IpRange[], selfMatch?: number) {
  const prefixes = new Map<number,Map<number,IpRange>>()
  for (const range of ranges) {
    if (!prefixes.has(range.size)) prefixes.set(range.size,new Map())
    prefixes.get(range.size)!.set(range.source,range)
  }
  return (value: number) => {
    for (const [size,networks] of prefixes) {
      const match = networks.get(value-value%size)
      if (!match) continue
      const result = match.base + value%match.span
      return result === value ? selfMatch : result
    }
  }
}
