import { sql } from 'kysely'
import { z } from 'zod'

const key=z.strictObject({id:recordKey.shape.ID,date:z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/)})
export default defineEventHandler(async event=>{
  const result=key.safeParse(getQuery(event))
  if(!result.success) throw createError({statusCode:400})
  const {id,date}=result.data
  const {rows}=await sql<{id_sensor:number|null,pcap_filename:string|null,time_iam:string}>
    `select id_sensor,pcap_filename,time_iam from ss7 where ID=cast(${id} as unsigned) and time_iam=${date} limit 1`.execute(database())
  const row=rows[0]
  if(!row?.pcap_filename) throw createError({statusCode:404})
  const file={stem:row.pcap_filename,date:row.time_iam.slice(0,19)}
  const sensor=await archiveSensor(row.id_sensor)
  if(!sensor) throw createError({statusCode:503})
  return withSensorExport(event,async(folder,signal)=>{
    const data=await sensorSipFile(managerEndpoint(sensor),file,'SS7',folder,signal)
    if(data.length<24 || ![0xa1b2c3d4,0xd4c3b2a1,0xa1b23c4d,0x4d3cb2a1].includes(data.readUInt32LE(0)))
      throw createError({statusCode:422})
    setResponseHeaders(event,{'content-type':'application/vnd.tcpdump.pcap',
      'content-disposition':'attachment; filename="ss7-'+id+'.pcap"'})
    return data
  })
})
