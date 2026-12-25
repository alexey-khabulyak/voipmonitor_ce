import { historyDigest } from './journal-feed.ts'

type Totals = { total:number, answered:number, average:number|null, expiry:number|null }
type Entry = { at:number, until:number, totals:Totals }
type Statement = { compile():{sql:string,parameters:readonly unknown[]} }
const entries=new Map<string,Entry>()
const ttl=30_000

// Keep only the aggregate, never CDR rows, filter values or dialled digits.
// The compiled aggregate includes resolved groups, headers and visibility.
// A token is only a hint. Rebuild the query under the current permissions.
export function journalTotals<T extends Statement>(previous:string|undefined, actor:string, revision:string,
  now:number, aggregate:(at:number)=>T) {
  function prepare(at:number) {
    const query=aggregate(at)
    const {sql,parameters}=query.compile()
    const key=historyDigest(JSON.stringify([actor,revision,at,sql,parameters]))
    return {query,key,at}
  }
  const cached=previous && entries.get(previous)
  if(cached && cached.at<=now && now<cached.until) {
    const candidate=prepare(cached.at)
    if(candidate.key===previous) return {...candidate,totals:cached.totals}
  }
  return {...prepare(now),totals:undefined}
}

export function keepJournalTotals(key:string,at:number,totals:Totals) {
  const until=Math.min(at+ttl,totals.expiry==null ? Infinity : totals.expiry*1000)
  if(until<=at) return
  if(entries.size>=256) entries.delete(entries.keys().next().value!)
  entries.set(key,{at,until,totals})
}

export function clearJournalTotals() {
  entries.clear()
}
