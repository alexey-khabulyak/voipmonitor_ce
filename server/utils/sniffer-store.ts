import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'kysely'
import type { CaptureOptions, CaptureFrame } from '../../shared/sniffer'
import type { SnifferSlot, SnifferPolicy } from './sniffer-feed'
import type { SnifferPcap } from './sniffer-pcap'

export async function captureSip(options:CaptureOptions, signal:AbortSignal, emit:(frame:CaptureFrame)=>void, pcap:SnifferPcap, policy?:SnifferPolicy) {
  const sensor = (await readRegistry()).sensors.find(s=>s.id===options.sensor && s.enabled)
  if (!sensor) return 'error' as const
  const endpoint = managerEndpoint(sensor)
  const table = (uid:SnifferSlot) => sql.table('livepacket_'+uid)
  return runSniffer({
    pcap,policy, slots:await snifferSlots(database(),process.env.VOIPUI_SNIFFER_UIDS),
    prepare:uid=>prepareSlot(database(),uid),
    status:uid=>managerSniffer(endpoint,'getlivesniffer',uid),
    start:(uid,parameters)=>managerSniffer(endpoint,'startlivesniffer',uid,parameters),
    stop:uid=>managerSniffer(endpoint,'stoplivesniffer',uid),
    async cursor(uid) {
      // PCAP times are from the sensor. Its clock can differ from both MySQL and Nitro.
      // The Manager reports whole seconds. Cross the next boundary before reusing a slot.
      const clock = await managerCaptureTime(endpoint)
      await delay(1050,undefined,{signal})
      const row = (await sql<{id:string}>`select coalesce(max(id),0) id from ${table(uid)}`
        .execute(database())).rows[0]!
      return {id:row.id,since:(clock+1000)*1000}
    },
    async read(uid,id) {
      return (await sql<{ id:string,data:Buffer }>`
        select id,data from ${table(uid)} where id > ${id} and id_sensor = ${sensor.id}
        order by id limit 16`.execute(database())).rows
    }
  },options,signal,emit)
}
