import { utcInstant,wallTime } from './wallTime.ts'

// Sensor DATETIME values are wall times, including the archive key.
// Convert only range bounds and instants used for display or calculations.
export function sensorStamp(ms:number,zone:string) {
  return (zone==='UTC'?new Date(ms).toISOString().slice(0,19):wallTime(ms,zone)).replace('T',' ')
}

export function sensorEpoch(value:string,zone:string) {
  const local=value.replace(' ','T')
  if(zone==='UTC') return Date.parse(local+'Z')
  try {
    const utc=utcInstant(local.slice(0,19),zone)
    return Date.parse(utc.slice(0,19)+local.slice(19)+'Z')
  } catch {
    // A repeated or skipped local hour has no unique instant.
    return NaN
  }
}
