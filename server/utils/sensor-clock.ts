import { sql,type RawBuilder } from 'kysely'
import { sensorStamp,sensorEpoch } from '../../shared/sensorTime.ts'

export const sensorZone=()=>process.env.NUXT_PUBLIC_SENSOR_TIMEZONE || 'UTC'
export const sensorMs=(value:string)=>sensorEpoch(value,sensorZone())
export const sensorSql=(ms:number)=>sensorStamp(ms,sensorZone())
export function sensorRange(hours:number,now=Date.now()) {
  return [sensorSql(now-hours*3600000),sensorSql(now)+'.999999'] as const
}
const instant=(utc:string)=>Date.parse(utc.replace(' ','T')+'Z')
export const sensorBoundary=(utc:string)=>sensorSql(instant(utc))+utc.slice(19)

// Keep WHERE on bare indexed DATETIME columns. For UTC report buckets
// compute the offsets in Node, including transitions inside the period.
export function sensorUtcColumn(field:RawBuilder<unknown>,from:string,to:string) {
  const zone=sensorZone()
  if(zone==='UTC') return field
  const offset=(sec:number)=>instant(sensorStamp(sec*1000,zone))/1000-sec
  const begin=Math.floor(instant(from)/1000),end=Math.ceil(instant(to)/1000)
  const cases=[]
  let prev=offset(begin)
  for(let a=begin;a<end;a+=86400) {
    let lo=a,hi=Math.min(end,a+86400)
    const next=offset(hi)
    if(next===prev) continue
    while(hi-lo>1) {
      const mid=Math.floor((lo+hi)/2)
      if(offset(mid)===prev) lo=mid
      else hi=mid
    }
    cases.push(sql`when ${field}<${sensorStamp(hi*1000,zone)} then ${-prev}`)
    prev=next
  }
  const seconds=cases.length ? sql`case ${sql.join(cases,sql` `)} else ${-prev} end` : sql`${-prev}`
  return sql`timestampadd(second,${seconds},${field})`
}
