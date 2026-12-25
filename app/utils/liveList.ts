import type { LiveCall } from '../../shared/live.ts'

export const liveFields = {
  caller:'Номер A', called:'Номер B', source:'IP A', destination:'IP B', proxy:'Прокси', callId:'Call-ID'
} as const

export function liveFilterKeys(masked: boolean) {
  const keys = Object.keys(liveFields) as (keyof typeof liveFields)[]
  return masked ? keys.filter(key => key === 'source' || key === 'destination' || key === 'proxy') : keys
}

export function liveColumns(masked = false) {
  const fields = {
    started:['Начало',115], caller:[liveFields.caller,120], called:[liveFields.called,120],
    state:['Статус',200], elapsed:['Длительность',106],
    source:[liveFields.source,130], destination:[liveFields.destination,130], sensor:['Сенсор',130],
    proxy:[liveFields.proxy,160], callId:['Call-ID',280]
  } as const
  return (Object.keys(fields) as (keyof typeof fields)[]).filter(key => !masked || key !== 'callId').map(key => ({
    key, label:fields[key][0], width:Number(fields[key][1]), visible:key !== 'callId' && key !== 'proxy'
  }))
}

export function emptyLiveFilters() {
  return { caller:'', called:'', source:'', destination:'', proxy:'', callId:'', sensor:'', search:'' }
}

// Only compare values within one leg. No filter data is sent back to the sensor.
export function liveMatcher(filters: ReturnType<typeof emptyLiveFilters>) {
  const { caller, called, source, destination, proxy, callId, sensor, search } = filters
  const term = search.toLowerCase()
  return (row: LiveCall) => {
    if (sensor && String(row.sensorId) !== sensor) return false
    if (caller && !row.caller.includes(caller) || called && !row.called.includes(called)) return false
    if (source && row.source !== source || destination && row.destination !== destination) return false
    if (proxy && !row.proxies.includes(proxy) || callId && !row.callId.includes(callId)) return false
    return !term || [row.caller,row.called,row.source,row.destination,...row.proxies,row.callId,
      row.sensor].some(value => value.toLowerCase().includes(term))
  }
}
