import type { AlertRule } from '../../shared/alerts.ts'
import { dotted } from '../../shared/ipRanges.ts'

export type CountryEvent={time:string, sensor:number|null, subscriber:string|null, domain:string|null, ip:number|null}

// Rows are in ascending time and ID order. Keep the last known country across the window boundary.
export function countryChanges(rule:AlertRule,rows:CountryEvent[],start:string,lookup:(ip:string)=>string|undefined) {
  const trusted=new Set(rule.trustedCountries?.split(/ *, */))
  const previous=new Map<string,string>()
  const countries=new Map<string,string|undefined>()
  let samples=0,value=0
  for(const row of rows) {
    if(!row.subscriber || row.ip==null || (rule.countryNumber && row.subscriber!==rule.countryNumber)) continue
    const ip=dotted(row.ip)
    if(!countries.has(ip)) countries.set(ip,lookup(ip))
    const country=countries.get(ip)
    if(!country) continue
    const key=JSON.stringify([row.sensor,row.subscriber,row.domain?.toLowerCase()||''])
    const old=previous.get(key)
    previous.set(key,country)
    if(!old || row.time<start || (rule.countryIp && ip!==rule.countryIp)) continue
    samples++
    if(old!==country && !trusted.has(country)) value++
  }
  // No comparable pair means no change of country. Report it as a measured
  // zero, so that a quiet subscriber ends the alarm and the next change raises it again.
  return {samples,value}
}
