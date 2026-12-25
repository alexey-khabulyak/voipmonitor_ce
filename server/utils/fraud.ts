import { sql } from 'kysely'
import type { filteredCalls } from './cdr-query.ts'
import type { AlertRule, Measurement } from '../../shared/alerts.ts'

// Both grouped metrics return the total population and the largest group
// in a single row. Binary keys distinguish case and trailing spaces even
// on a case-insensitive, space-padded sensor collation.
export function fraudAggregate(rule:AlertRule, calls:ReturnType<typeof filteredCalls>) {
  if (rule.metric==='fraudDestination') {
    // Prefixes are validated decimal strings. International numbers need
    // at least two digits, including when a one-digit prefix is selected.
    const prefixes=rule.countryPrefixes!.split(',').map(p=>p.trim())
    const pattern='^([+]|00)('+prefixes.map(p=>p.length===1?p+'[0-9]':p).join('|')+')[0-9]*$'
    const matches=calls.where(sql<boolean>`cdr.called regexp ${pattern} and cdr.called not regexp '[^+0-9]'`)
      .select(sql<number>`count(*)`.as('n'))
    return sql<{samples:string,largest:string}>`
      select n as samples, n as largest from ${matches.as('destinations')}`
  }
  const quota=rule.metric==='fraudQuota'
  const field=quota?sql`cdr.caller`:sql`cdr.called`
  let filtered=calls.where(sql<boolean>`length(${field}) > 0`)
  if (quota) filtered=filtered.where(sql<boolean>`cdr.price_customer_currency_id=${rule.currencyId}
    and cdr.price_customer_mult1000000 is not null`)
  else if (rule.destination) filtered=filtered.where('cdr.called','=',rule.destination)
    .where(sql<boolean>`cast(cdr.called as binary)=cast(${rule.destination} as binary)`)
  const amount=quota?sql`sum(cdr.price_customer_mult1000000)`:sql`count(*)`
  const grouped=filtered.select([sql<number>`count(*)`.as('n'),amount.as('amount')])
    .groupBy(sql`cast(${field} as binary)`)
  return sql<{samples:string|null,largest:string|null}>`
    select sum(n) as samples, max(amount) as largest from ${grouped.as('per_number')}`
}

export interface FraudCall {
  caller:string|null, called:string|null, price:number|string|null, currency:number|null
}

// Only explicit international formats are unambiguous without a local country plan.
export function fraudReading(rule:AlertRule,rows:FraudCall[]):Measurement {
  const prefixes=rule.countryPrefixes?.split(',').map(p=>p.trim()) ?? []
  const grouped=new Map<string,bigint>()
  let samples=0
  for(const row of rows) {
    if (rule.metric==='fraudDestination') {
      const match=/^(?:\+|00)([1-9]\d+)$/.exec(row.called??'')
      if (match && prefixes.some(p=>match[1]!.startsWith(p))) samples++
      continue
    }
    const price=rule.metric==='fraudQuota'
    const key=price ? row.caller : row.called
    if (!key || (price ? row.price==null||row.currency!==rule.currencyId : rule.destination && key!==rule.destination)) continue
    grouped.set(key,(grouped.get(key)??BigInt(0))+(price?BigInt(row.price!):BigInt(1)))
    samples++
  }
  if (rule.metric==='fraudDestination') return {value:samples,samples}
  let largest:bigint|undefined
  for (const value of grouped.values()) if (largest==null||value>largest) largest=value
  if (rule.metric==='fraudQuota') return {samples,value:largest==null?null:Number(largest)/1000000}
  return {samples,value:Number(largest??BigInt(0))}
}
