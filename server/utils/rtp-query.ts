import { sql, type SqlBool, type RawBuilder } from 'kysely'
import { codecIds, endpointKeys, metricKeys, type RtpSide } from '../../shared/rtp.ts'
import type { TemplateGroup } from '../../shared/cdrTemplates'

// sniffer/calltable.h: primary stream = 2, caller = 4, called = 8.
// Keep any additional bits (e.g. SRTP) out of direction comparisons.
const sideBits = { rtpA: 4, rtpB: 8 }
export const rtpDirection = sql<number | null>`(r.flags & 12)`

// Use the journal MOS on primary streams. For other SSRCs prefer F2,
// falling back to the lower available F1/adaptive estimate.
const f1 = sql`nullif(nullif(r.mos_f1_mult10, 0), 255)`
const adapt = sql`nullif(nullif(r.mos_adapt_mult10, 0), 255)`
export const streamMos = sql<number | null>`case
  when (r.flags & 2) = 2 and ${rtpDirection} = 4 then nullif(nullif(cdr.a_mos_min_mult10, 0), 255)
  when (r.flags & 2) = 2 and ${rtpDirection} = 8 then nullif(nullif(cdr.b_mos_min_mult10, 0), 255)
  else coalesce(nullif(nullif(r.mos_f2_mult10, 0), 255),
    case when ${f1} < ${adapt} then ${f1} else coalesce(${adapt}, ${f1}) end)
  end`

const columns = {
  SrcIp: sql`r.saddr`, DstIp: sql`r.daddr`, SrcPort: sql`r.sport`, DstPort: sql`r.dport`,
  Mos: streamMos, Loss: sql`r.packet_loss_perc_mult1000`,
  Jitter: sql`r.avgjitter_mult10`, Peak: sql`r.maxjitter_mult10`,
}

export function ipNumber(value: string) {
  return value.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
}

export function streamCondition(f: TemplateGroup, side: RtpSide) {
  const conditions: RawBuilder<SqlBool>[] = []
  for (const key of endpointKeys) {
    if (key === 'Codec') continue
    const input = f[`${side}${key}`]
    if (input != null) {
      const value = typeof input === 'string' ? ipNumber(input) : input
      conditions.push(sql<SqlBool>`${columns[key]} = ${value}`)
    }
  }
  const codec = f[`${side}Codec`]
  if (codec) conditions.push(sql<SqlBool>`r.payload in (${sql.join(codecIds(codec)!)})`)
  for (const key of metricKeys) {
    const min = f[`${side}${key}Min`], max = f[`${side}${key}Max`]
    if (min != null) conditions.push(sql<SqlBool>`${columns[key]} >= ${min}`)
    if (max != null) conditions.push(sql<SqlBool>`${columns[key]} <= ${max}`)
  }
  if (!conditions.length && !f[side]) return
  const absent = f[side] === 'absent'
  // Unclassified packets cannot prove that a particular direction was missing.
  conditions.push(absent
    ? sql<SqlBool>`coalesce(${rtpDirection}, 0) <> ${side === 'rtpA' ? 8 : 4}`
    : sql<SqlBool>`${rtpDirection} = ${sideBits[side]}`)
  // All constraints on a direction must match the SAME stream. Independent
  // EXISTS predicates for A and B keep totals and pages invariant under fan-out.
  const exists = sql<SqlBool>`exists (select 1 from cdr_rtp r
    where r.cdr_ID = cdr.ID and r.calldate = cdr.calldate and r.received > 0
    and ${sql.join(conditions, sql` and `)})`
  return absent ? sql<SqlBool>`not ${exists}` : exists
}
