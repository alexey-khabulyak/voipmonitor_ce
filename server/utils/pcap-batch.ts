import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { maxSelectedCalls } from '../../shared/cdr.ts'

// Keep the originals inside Nitro. Each successful response authorizes exactly
// one continuation, including when two exports by the same user overlap.
type State = {
  owner:string, revision:string, remaining:number,
  sources:Set<number>, targets:Set<number>,
}

export function pcapBatches() {
  const pending = new Map<string,{ state:State, timer:NodeJS.Timeout }>()

  function resume(token:string,owner:string,revision:string):State {
    if (token.startsWith('start:')) {
      const count = token.slice(6)
      if (!/^[1-9]\d{0,3}$/.test(count) || Number(count)>maxSelectedCalls)
        throw createError({statusCode:400})
      return {owner,revision,remaining:Number(count),sources:new Set(),targets:new Set()}
    }
    const entry = pending.get(token)
    if (!entry || entry.state.owner !== owner || entry.state.revision !== revision)
      throw createError({statusCode:409,statusMessage:'Expired PCAP batch'})
    clearTimeout(entry.timer)
    pending.delete(token)
    return entry.state
  }

  return (token:string,owner:string,revision:string) => {
    const state = resume(token,owner,revision)
    return (pairs:[number,number][]) => {
      // The helper already checks within each file. A replacement must also
      // never reveal the source of a different CDR, in either selection order.
      for (const [source,target] of pairs) {
        if (state.targets.has(source) || state.sources.has(target))
          throw createError({statusCode:415,statusMessage:'Overlapping IP addresses'})
        if (source) state.sources.add(source)
        if (target) state.targets.add(target)
        if (state.sources.size>65535 || state.targets.size>65535) throw createError({statusCode:413})
      }
      if (--state.remaining === 0) return 'done'
      if (pending.size >= 16 || [...pending.values()].filter(item=>item.state.owner===owner).length>=4) throw createError({statusCode:429})
      const next = randomUUID()
      // Terminated workers cannot notify us after cancellation.
      const timer = setTimeout(()=>pending.delete(next),120000)
      timer.unref()
      pending.set(next,{state,timer})
      return next
    }
  }
}

export const resumePcapBatch = pcapBatches()
