import { sql, type RawBuilder, type SqlBool } from 'kysely'
import type { DirectoryGroup } from '../../shared/directories.ts'
import { ipMembership } from './call-direction.ts'
import { addressRange } from './visibility.ts'
import type { callSource } from './cdr-query.ts'
import { ipNumber } from './rtp-query.ts'
import { dimensions, isGroupDimension, summaryGroupKey, type Dimension } from '../../shared/cdrSummary.ts'
import { codecFamilies } from '../../shared/rtp.ts'

type Directories = ReadonlyMap<string, DirectoryGroup>

// Resolve both sides and drill-down from the same authorized snapshot. First matching IP group wins.
export function summaryBucket(key: Dimension, directories?: Directories) {
  if (!isGroupDimension(key)) return summaryBuckets[key]
  if (!directories) throw new Error('Unresolved IP groups')
  const ip = key === 'summaryGroupA' ? sql`cdr.sipcallerip` : sql`cdr.sipcalledip`
  const cases = [...directories.values()].filter(group => group.kind === 'ip').map(group => {
    const member = ipMembership(group.entries.map(addressRange))
    return sql`when ${member(ip)} then ${summaryGroupKey(group.name)}`
  })
  return sql`case when ${ip} is null then null ${sql.join(cases, sql` `)} else 'other' end`
}

// Group by the primary CDR codec family, independently of any RTP stream filters.
const families = Object.values(codecFamilies).filter(ids => ids.length > 1)
export const summaryBuckets = {
  summarySip: sql`cdr.lastSIPresponseNum`,
  summaryCodec: sql`case when cdr.payload < 0 then null
    ${sql.join(families.map(ids => sql`when cdr.payload in (${sql.join(ids)}) then ${ids[0]}`), sql` `)}
    else cdr.payload end`,
  summaryIpA: sql`cdr.sipcallerip`, summaryIpB: sql`cdr.sipcalledip`,
}

function isAddress(key: Dimension) {
  return key === 'summaryIpA' || key === 'summaryIpB'
}

export function summaryBucketValue(key: Dimension, bucket: unknown) {
  if (bucket == null) return 'missing'
  return isAddress(key) ? [24, 16, 8, 0].map(shift => (Number(bucket) >>> shift) & 255).join('.')
    : String(bucket)
}

export function summaryConditions(filters: Partial<Record<Dimension, string>>, directories?: Directories) {
  const terms: RawBuilder<SqlBool>[] = []
  for (const key of dimensions) {
    const value = filters[key]
    if (value == null) continue
    const bucket = summaryBucket(key, directories)
    if (value === 'missing') terms.push(sql<SqlBool>`${bucket} is null`)
    else {
      const match = isAddress(key) ? ipNumber(value)
        : key === 'summarySip' || key === 'summaryCodec' ? Number(value) : value
      terms.push(sql<SqlBool>`${bucket} = ${match}`)
    }
  }
  return terms
}

const pageSize = 50
export function aggregateCalls(calls: ReturnType<typeof callSource>, key: Dimension, page: number, masked = false, directories?: Directories) {
  return calls.select([
    summaryBucket(key, directories).as('bucket'),
    sql<number>`count(*)`.as('calls'),
    sql<number>`count(cdr.connect_duration)`.as('answered'),
    sql<number | null>`sum(cdr.connect_duration)`.as('talk'),
    sql<number>`sum(count(*)) over ()`.as('total'),
    sql<number>`count(*) over ()`.as('buckets'),
    (!masked && key === 'summarySip'
      ? sql<string | null>`case when min(response.lastSIPresponse) = max(response.lastSIPresponse)
          then min(response.lastSIPresponse) end`
      : sql<null>`null`).as('reason'),
  ]).groupBy('bucket').orderBy('calls', 'desc').orderBy('bucket')
    .limit(pageSize).offset((page - 1) * pageSize)
}

type Rows = Awaited<ReturnType<ReturnType<typeof aggregateCalls>['execute']>>
export function summaryResult(rows: Rows, key: Dimension) {
  return {
    total: Number(rows[0]?.total ?? 0),
    pages: Math.ceil(Number(rows[0]?.buckets ?? 0) / pageSize),
    rows: rows.map(row => {
      const value = summaryBucketValue(key, row.bucket)
      const talk = row.talk == null ? null : Number(row.talk)
      const answered = Number(row.answered)
      return { value, reason: row.reason, calls: Number(row.calls), answered, talk,
        average: talk == null ? null : Math.round(talk / answered) }
    }),
  }
}
