import { z } from 'zod'
import { nativeRegistry } from './native-sensors.ts'
import type { Endpoint } from './manager'
import { managerHost,configuredManager, managerKeyReader, nativeManagerPair } from './native-manager.ts'

const address = z.object({ host: z.ipv4(), port: z.number().int().min(1).max(65535) })
const nativeKey=managerKeyReader(()=>nativeManagerPair(database()))
const sensor = address.extend({
  id: z.number().int().min(1).max(65535),
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.() -]+$/u),
  enabled: z.boolean()
}).strict()
function schema(item:z.ZodType<Sensor>) {
  return z.strictObject({
    revision: z.number().int().positive(),
    sensors: z.array(item).max(32)
  }).refine(({ sensors }) =>
    new Set(sensors.map(s => s.id)).size === sensors.length &&
    new Set(sensors.map(s => s.host.toLowerCase() + ':' + s.port)).size === sensors.length)
}
export const nativeRegistrySchema=schema(sensor.extend({host:managerHost}))

type Sensor = z.infer<typeof sensor>
export async function readRegistry() {
  return nativeRegistry(database())
}
export function managerEndpoint(item: Pick<Sensor,'host'|'port'>): Endpoint {
  return configuredManager(item,nativeKey)
}

// Only unassigned calls can use a fallback. A missing, disabled or ambiguous
// unnumbered row must never redirect a numbered call.
export function runtimeSensors(sensors:Sensor[],unnumbered:Sensor|null|undefined) {
  const unchanged={sensors,fallback:undefined}
  if(unnumbered===null && sensors.length===1 && sensors[0]?.enabled) return {sensors,fallback:sensors[0]}
  if(!unnumbered?.enabled) return unchanged
  const matching=sensors.filter(s=>s.host.toLowerCase()===unnumbered.host.toLowerCase() && s.port===unnumbered.port)
  if(matching.length) return matching.length===1 && matching[0]?.enabled ? {sensors,fallback:matching[0]} : unchanged
  return {sensors:[...sensors,unnumbered],fallback:unnumbered}
}

export async function readManagerRegistry() {
  const {revision,sensors,unnumbered}=await nativeRegistry(database())
  return {revision,...runtimeSensors(sensors,unnumbered)}
}

export async function archiveSensor(id:number|null) {
  const {sensors,fallback}=await readManagerRegistry()
  return forCall(sensors,id,fallback)
}

export function forCall(sensors: Sensor[], id: number | null, fallback?:Sensor) {
  if (id == null || id===0) return fallback?.enabled ? fallback : undefined
  return sensors.find(s => s.enabled && s.id === id)
}
