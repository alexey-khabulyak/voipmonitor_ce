export type SensorConfig = {
  id:number, name:string, host:string, port:number, enabled:boolean
}
export type SensorMetrics = {
  cps:number|null, incoming:number|null, outgoing:number|null, drops:number|null,
  queue:{ unit:'files'|'rows', count:number }|null
}
export type SensorStatus = SensorConfig & {
  version:string, latency:number|null, lastSeen:number|null, connected:number|null,
  metrics:SensorMetrics|null
}
export type RegistryRights = { add:boolean, edit:boolean, remove:boolean, canDisable?:boolean, skipped:number }
export type SensorSnapshot = { native?:RegistryRights, revision:number, updated:number, sensors:SensorStatus[] }
export type SensorUpdate = { channel:'sensors.status', snapshot:SensorSnapshot|null }
