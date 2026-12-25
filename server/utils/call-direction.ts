import { sql, type SqlBool, type RawBuilder } from 'kysely'
import type { DirectoryGroup } from '../../shared/directories.ts'
import type { CallDirection } from '../../shared/cdr.ts'
import { addressRange } from './visibility.ts'

type Range = readonly [number,number]

// Coalesce overlapping/adjacent subnets and use one IN list for individual hosts.
export function ipMembership(ranges:Range[]) {
  const merged:Range[]=[]
  for (const [low,high] of ranges.sort((a,b)=>a[0]-b[0])) {
    const last=merged.at(-1)
    if (last && last[1]+1>=low) merged[merged.length-1]=[last[0],Math.max(last[1],high)]
    else merged.push([low,high])
  }
  return (ip:RawBuilder<unknown>) => {
    const hosts:number[]=[]
    const terms:RawBuilder<SqlBool>[]=[]
    for (const [low,high] of merged) {
      if (low===high) hosts.push(low)
      else terms.push(sql<SqlBool>`${ip} between ${low} and ${high}`)
    }
    if (hosts.length) terms.push(sql<SqlBool>`${ip} in (${sql.join(hosts)})`)
    return terms.length ? sql<SqlBool>`(${sql.join(terms,sql` or `)})` : sql<SqlBool>`0`
  }
}

// GUI 2026.9.2.901 checks the two SIP addresses independently. A call
// between trunks satisfies both filters even though its column has one value.
export function nativeTrunkSql(directories:Map<string,DirectoryGroup>) {
  const ranges=[...directories.values()].filter(g=>g.kind==='ip' && g.trunk)
    .flatMap(g=>g.entries.map(addressRange))
  const trunk=ipMembership([...ranges])
  const a=sql`cdr.sipcallerip`, b=sql`cdr.sipcalledip`
  const from=trunk(a), to=trunk(b)
  function condition(direction:CallDirection) {
    if (direction==='unknown') throw new Error('Unsupported trunk filter')
    if (!ranges.length) return sql<SqlBool>`1`
    if (direction==='inbound') return from
    if (direction==='outbound') return to
    return sql<SqlBool>`(not ${from} and not ${to})`
  }
  function column() {
    if (!ranges.length) return
    const branches=ranges.map(range=>{
      const member=ipMembership([range])
      return sql`when ${member(a)} then 'inbound' when ${member(b)} then 'outbound'`
    })
    return sql<CallDirection>`case ${sql.join(branches,sql` `)} else 'internal' end`
  }
  return {condition,column}
}

// Local directories retain the Server/Trunk classification used by saved searches.
export function callDirectionSql(directories:Map<string,DirectoryGroup>) {
  const a=sql`cdr.sipcallerip`, b=sql`cdr.sipcalledip`
  const groups=[...directories.values()].filter(g=>g.kind==='ip')
    .map(g=>({trunk:g.trunk,server:g.server,ranges:g.entries.map(addressRange)}))
  const trunk=ipMembership(groups.filter(g=>g.trunk).flatMap(g=>g.ranges))
  const server=ipMembership(groups.filter(g=>g.server).flatMap(g=>g.ranges))
  const any=ipMembership(groups.flatMap(g=>g.ranges))
  const common=groups.map(g=>{
    const member=ipMembership(g.ranges)
    return sql`(${member(a)} and ${member(b)})`
  })
  const inbound=sql`(${trunk(a)} and ${server(b)})`
  const outbound=sql`(${server(a)} and ${trunk(b)})`
  return sql<CallDirection>`case
    when ${a} is null or ${b} is null then 'unknown'
    when ${inbound} then case when ${outbound} then 'unknown' else 'inbound' end
    when ${outbound} then 'outbound'
    when ${common.length ? sql.join(common,sql` or `) : sql`0`} then 'internal'
    when not ${any(a)} and not ${any(b)} then 'internal'
    else 'unknown' end`
}
