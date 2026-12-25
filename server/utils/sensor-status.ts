import type { SensorConfig, SensorMetrics, SensorSnapshot, SensorStatus } from '../../shared/sensor-status.ts'
import { parseLiveCalls } from './live-calls.ts'

function object(value:unknown): Record<string,unknown> {
  return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {}
}
function count(value:unknown) {
  if (typeof value !== 'number' && !(typeof value==='string' && /^\d+$/.test(value))) return null
  const n=Number(value)
  return Number.isSafeInteger(n) && n>=0 ? n : null
}
function mbps(value:unknown) {
  const match=typeof value==='string' && /^(\d+(?:\.\d+)?) Mb\/s$/.exec(value)
  return match && Number.isFinite(Number(match[1])) ? Number(match[1]) : null
}

function sqlQueue(values:Record<string,unknown>):SensorMetrics['queue'] {
  // SQLf.query_count is the total number of pending queue files, not a rate.
  const files=count(object(values.sqlf).query_count)
  if (files!==null) return {unit:'files',count:files}
  const sizes=Object.entries(object(values.sqlq)).filter(([key])=>/^(cloud_size|(?:C|Cr|ch|M|SM|R|7|L|Cl|H|O|i\d+_)\d+)$/.test(key))
  if (!sizes.length) return null
  let rows=0
  for (const [,value] of sizes) {
    const n=count(value)
    if (n===null) return null
    rows+=n
  }
  return Number.isSafeInteger(rows) ? {unit:'rows',count:rows} : null
}

export function parseSensorMetrics(raw:string):SensorMetrics {
  const root=object(JSON.parse(raw))
  const values=object(root.pbStatValues), traffic=object(values.traffic)
  return {
    cps:count(object(values.ps).calls_new), incoming:mbps(traffic.mbps_in), outgoing:mbps(traffic.mbps_out),
    drops:count(root.pbCountPacketDrop), queue:sqlQueue(values)
  }
}

type Registry={ revision:number, sensors:SensorConfig[], native?:SensorSnapshot['native'] }
type Read=(sensor:SensorConfig, command:'getversion'|'listcalls'|'stats')=>Promise<string>
export function createSensorMonitor(registry:()=>Registry|Promise<Registry>, read:Read) {
  const seen=new Map<string,number>()
  let current:{ revision:number, result:Promise<SensorSnapshot> }|undefined
  const key=(s:SensorConfig)=>[s.id,s.host,s.port].join('/')
  async function check(sensor:SensorConfig):Promise<SensorStatus> {
    const id=key(sensor)
    const row:SensorStatus={...sensor,version:'',latency:null,lastSeen:seen.get(id)??null,
      connected:null,metrics:null}
    if (!sensor.enabled) return row
    const start=Date.now()
    try { row.version=await read(sensor,'getversion') } catch { return row }
    row.lastSeen=Date.now()
    row.latency=row.lastSeen-start
    const [metrics,connected]=await Promise.all([
      read(sensor,'stats').then(parseSensorMetrics).catch(()=>null),
      read(sensor,'listcalls').then(raw=>{
        const {rows,limited}=parseLiveCalls(raw,sensor)
        return limited ? null : rows.filter(call=>call.connected).length
      }).catch(()=>null)
    ])
    return {...row,metrics,connected}
  }
  return async ():Promise<SensorSnapshot>=>{
    const input=registry()
    const {revision,sensors,native}=input instanceof Promise ? await input : input
    if (current?.revision===revision) return current.result
    const active=new Set(sensors.filter(s=>s.enabled).map(key))
    for (const id of seen.keys()) if (!active.has(id)) seen.delete(id)
    const result=Promise.all(sensors.map(check)).then(rows=>{
      if (current?.result===result) {
        for (const row of rows) if (row.lastSeen) seen.set(key(row),row.lastSeen)
      }
      return {revision,sensors:rows,updated:Date.now(),...native?{native}:{}}
    }).finally(()=>{ if (current?.result===result) current=undefined })
    current={revision,result}
    return result
  }
}

export function createStatusFeed(check:()=>Promise<SensorSnapshot>,period=10000) {
  type Send=(payload:string)=>void
  const listeners=new Set<Send>()
  let timer:ReturnType<typeof setTimeout>|undefined
  let running=false
  let latest:string|undefined
  async function poll() {
    running=true
    const snapshot=await check().catch(()=>null)
    running=false
    const frame=JSON.stringify({channel:'sensors.status',snapshot})
    if (!listeners.size) return
    latest=frame
    for (const send of listeners) send(frame)
    if (listeners.size) timer=setTimeout(poll,period)
  }
  return (send:Send)=>{
    listeners.add(send)
    if (latest) send(latest)
    else if (!running) void poll()
    return ()=>{
      listeners.delete(send)
      if (!listeners.size) { clearTimeout(timer); latest=undefined }
    }
  }
}
