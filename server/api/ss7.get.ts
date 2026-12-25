import { sensorRange } from '../utils/sensor-clock.ts'
import { sql } from 'kysely'
import { ss7Query, ss7Ranges } from '../../shared/ss7'

interface IsupRow {
  ID:string, time_iam:string,time_acm:string|null,time_cpg:string|null,time_anm:string|null,time_rel:string|null,time_rlc:string|null,
  caller_number:string|null,called_number:string|null,cic:number|null,opc:number|null,dpc:number|null,
  src:string|null,dst:string|null,progress_time:number|null,hasPcap:number,
  duration:number|null,connect_duration:number|null,rel_cause_indicator:number|null,id_sensor:number|null,
  state:keyof typeof import('../../shared/ss7').isupStates|null,last_message_type:string|null,
}

export default defineEventHandler(async event=>{
  const query=getQuery(event),db=database()
  if (query.check==='1') {
    try {
      await sql`select time_iam,cic,opc,dpc,state,src_ip,dst_ip,progress_time,pcap_filename from ss7 limit 0`.execute(db)
      return {enabled:true,rows:[] as IsupRow[],more:false}
    } catch {return {enabled:false,rows:[] as IsupRow[],more:false}}
  }
  const parsed=ss7Query.safeParse(query)
  if (!parsed.success) throw createError({statusCode:400})
  const {hours=24,page,number,caller,called,state,sensor,from,to,callerCountry,calledCountry}=parsed.data
  const [start,end]=sensorRange(hours)
  const conditions=from && to?[sql`time_iam >= ${sqlDate(new Date(from))}`,sql`time_iam < ${sqlDate(new Date(to))}`]:
    [sql`time_iam >= ${start}`,sql`time_iam <= ${end}`]
  if(number) conditions.push(sql`(caller_number=${number} or called_number=${number})`)
  if(caller) conditions.push(sql`caller_number=${caller}`)
  if(called) conditions.push(sql`called_number=${called}`)
  if(callerCountry) conditions.push(sql`caller_number_country_code=${callerCountry}`)
  if(calledCountry) conditions.push(sql`called_number_country_code=${calledCountry}`)
  if(sensor!=null) conditions.push(sql`id_sensor=${sensor}`)
  for(const k of ss7Ranges) {
    const min=parsed.data[`${k}Min`],max=parsed.data[`${k}Max`]
    const exact=k==='cic'||k==='opc'||k==='dpc'?parsed.data[k]:undefined
    if(min!=null) conditions.push(sql`${sql.ref(k)} >= ${min}`)
    if(max!=null) conditions.push(sql`${sql.ref(k)} < ${max}`)
    if(exact!=null) conditions.push(sql`${sql.ref(k)} = ${exact}`)
  }
  if (state) conditions.push(sql`state=${state}`)
  try {
    const {rows}=await sql<IsupRow>`select ID,time_iam,time_acm,time_cpg,time_anm,time_rel,time_rlc,
      inet_ntoa(src_ip) as src,inet_ntoa(dst_ip) as dst,progress_time,
      (pcap_filename is not null and pcap_filename<>'') as hasPcap,
      caller_number,called_number,cic,opc,dpc,duration,connect_duration,rel_cause_indicator,id_sensor,state,last_message_type
      from ss7 where ${sql.join(conditions,sql` and `)}
      order by time_iam desc,ID desc limit 101 offset ${(page-1)*100}`.execute(db)
    return {enabled:true,rows:rows.slice(0,100),more:rows.length>100}
  } catch {throw createError({statusCode:503,statusMessage:'SS7 unavailable'})}
})
