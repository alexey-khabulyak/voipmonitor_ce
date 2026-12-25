type Result<T> = { status:'fulfilled', value:T } | { status:'rejected' }
type Slot<T> = {
  pending?:Promise<void>, result?:Result<T>, until:number, failures:number, delivered:boolean
}

// A busy Manager keeps its own request. Once another sensor has answered,
// publish a partial snapshot instead of spending the whole poll on a straggler.
export function sensorPoll<T>(ttl:number, grace=600, clock=Date.now) {
  const slots = new Map<number,Slot<T>>()
  let generation = 0
  let owner:AbortSignal | undefined
  return async <S extends {id:number}>(revision:number, sensors:S[], read:(sensor:S)=>Promise<T>, signal?:AbortSignal) => {
    if (revision !== generation || owner !== signal) {
      slots.clear()
      generation = revision
      owner = signal
    }
    const now = clock()
    const batch = sensors.map(sensor => {
      const slot:Slot<T> = slots.get(sensor.id) ?? { until:0, failures:0, delivered:false }
      slots.set(sensor.id,slot)
      if (!slot.pending && (now >= slot.until || (!ttl && slot.delivered && !slot.failures))) {
        slot.result = undefined
        slot.delivered = false
        slot.pending = (async () => {
          try {
            const value = await read(sensor)
            slot.result = { status:'fulfilled', value }
            slot.failures = 0
            // A late Live reply can be picked up once on the next tick.
            slot.until = clock() + (ttl || 2000)
          } catch {
            slot.result = { status:'rejected' }
            slot.until = clock() + Math.min(30000, 4000 * 2 ** Math.min(slot.failures++,3))
          }
        })().finally(() => { slot.pending = undefined })
      }
      return slot
    })
    const pending = batch.flatMap(s => s.pending ? [s.pending] : [])
    if (pending.length) {
      const all = Promise.all(pending)
      if (batch.length === 1) await all
      else {
        let timer:ReturnType<typeof setTimeout> | undefined
        await Promise.race([all, new Promise<void>(resolve => { timer = setTimeout(resolve,grace) })])
        clearTimeout(timer)
        // Give a slow but working sensor a chance if none answered yet.
        if (!batch.some(s => s.result?.status === 'fulfilled')) {
          await Promise.any(batch.map(async s => {
            await s.pending
            if (s.result?.status !== 'fulfilled') throw new Error('Sensor unavailable')
          })).catch(() => {})
        }
      }
    }
    return batch.map((slot):Result<T> => {
      if (slot.result) slot.delivered = true
      return slot.result ?? { status:'rejected' }
    })
  }
}
