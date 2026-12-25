import { createError } from 'h3'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import { z } from 'zod'
import type { ReportTable } from '../../shared/nativeReportPreview.ts'
import { validMember } from '../../shared/directories.ts'
import type { Schema } from './db.ts'
import { addressRange } from './visibility.ts'
import { ipMembership } from './call-direction.ts'

type Source='from_own_clients'|'from_own_servers'|'from_public_trunks'
type Summary={ip:string,total:number,connected:number,mos:number[],oneWay:number,missing:number}

function invalid():never { throw createError({statusCode:422,statusMessage:'Unsupported diagnostic settings'}) }

export function mosIntervals(raw:string|null) {
  if (raw==null) return [3.1,3.6,4]
  try {
    const intervals=z.array(z.tuple([z.number().positive().max(5),z.string()])).min(1).max(15).parse(JSON.parse(raw))
    const limits=intervals.map(([n])=>n)
    if (limits.some((n,i)=>i && n<=limits[i-1]!)) invalid()
    return limits
  } catch { invalid() }
}

export function diagnosticTables(rows:Summary[],limits:number[]):ReportTable[] {
  const columns=['IP','Total','Connected']
  const result:ReportTable[]=[]
  const quality=rows.filter(r=>r.mos.some(n=>Number(n)>0))
  if (quality.length) result.push({headings:[...columns,...limits.map((v,i)=>'MOS '+(i ? limits[i-1]+'–' : '< ')+v)],
    lines:quality.map(r=>[r.ip,String(r.total),String(r.connected),...r.mos.map(String)])})
  for (const [field,title] of [['oneWay','One-way audio'],['missing','Missing RTP']] as const) {
    const lines=rows.filter(r=>Number(r[field])>0).map(r=>[r.ip,String(r.connected),String(r.connected),String(r[field])])
    if (lines.length) result.push({headings:[...columns,title],lines})
  }
  return result
}

export async function callDiagnostics(db:Kysely<Schema>,source:Source,where:RawBuilder<unknown>) {
  const {rows}=await sql<{ip:string|null}>`select ip from cb_ip_groups where
    ${source==='from_public_trunks' ? sql`trunk=1` : sql`server=1`} limit 501`.execute(db)
  const addresses=rows.flatMap(row=>row.ip?.split(/[,;\s]+/).filter(Boolean) ?? [])
  if (rows.length>500 || addresses.length>4096 || addresses.some(ip=>!validMember('ip',ip))) invalid()
  if (!addresses.length) return []
  const included=ipMembership(addresses.map(addressRange))
  const settings=await sql<{mos_intervals:string|null}>`select mos_intervals from report_problems_settings limit 2`.execute(db)
  if (settings.rows.length>1) invalid()
  const limits=mosIntervals(settings.rows[0]?.mos_intervals ?? null)
  const counts=limits.map((threshold,i)=>sql`sum(case when c.a_mos_min_mult10<${threshold*10}
      ${i ? sql`and c.a_mos_min_mult10>=${limits[i-1]!*10}` : sql``} then 1 else 0 end) as ${sql.ref('mos'+i)}`)
  const result=await sql<Omit<Summary,'mos'> & Record<`mos${number}`,number>>`select inet_ntoa(c.sipcallerip) ip,
    count(*) total,count(c.connect_duration) connected,${sql.join(counts)},
    sum(c.connect_duration is not null and ((c.a_saddr is null)<>(c.b_saddr is null))) oneWay,
    sum(c.connect_duration is not null and c.a_saddr is null and c.b_saddr is null) missing
    from cdr c where ${where} and c.sipcallerip is not null
      and ${included(source==='from_own_clients' ? sql`c.sipcalledip` : sql`c.sipcallerip`)}
    group by c.sipcallerip order by total desc,c.sipcallerip limit 10001`.execute(db)
  if (result.rows.length>10000) invalid()
  return diagnosticTables(result.rows.map(r=>({...r,mos:limits.map((_,i)=>Number(r[`mos${i}`]))})),limits)
}
