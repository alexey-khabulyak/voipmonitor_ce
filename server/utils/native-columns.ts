import { columnSettings, restoreColumns, type JournalColumn } from '../../app/utils/cdrColumns.ts'

// Ext grid IDs are dataIndex[/headerLang]. Simple CDR, nested grids and
// configurable sensor headers have different keys and are left alone.
const fields:Record<GridKey,Record<string,string>> = {
  cdrColumns:{
    calldate:'calldate2e', duration:'duration2', caller:'caller2', called:'called2',
    lastSIPresponseNum:'lastresponse',
  },
  liveColumns:{
    sensor:'id_sensor/sensor', started:'calldate/time', elapsed:'duration',
    caller:'caller', called:'called', source:'callerip/callerip', destination:'calledip/calledip',
    proxy:'sipproxies/sipproxies', state:'lastSIPresponseNum',
  },
}
export const gridNames = {
  cdrColumns:'grid_configuration_CDR.Grid',
  liveColumns:'grid_configuration_SPY.Grid',
}
export type GridKey = keyof typeof gridNames
type Config = Record<string,unknown>
const object = (x:unknown):x is Config => !!x && typeof x==='object' && !Array.isArray(x)

// With bigNumberStrings the result of a MySQL boolean expression can be "0".
export function personalGridRow(rows:{personal:number|string|null,config:string|null}[]) {
  if(!rows.length) return true
  const row=rows[0]!
  return rows.length===1 && (row.personal===1 || row.personal==='1') && row.config!==null
}

export function nativeGrid(key:GridKey,raw:string,defaults:JournalColumn[]) {
  // Never send the raw configuration (sorters, custom fields, etc.) to the client.
  if(raw.length>65536) return null
  let config:unknown
  try { config=JSON.parse(raw) } catch { return null }
  if(!object(config)) return null
  const ids=fields[key]
  const mapped=defaults.filter(c=>ids[c.key])
  const entries = new Map<string,Config>()
  for(const column of mapped) {
    const id=ids[column.key]!
    const entry=config[id]===undefined ? {} : config[id]
    if(!object(entry)) return null
    entries.set(id,entry)
  }

  const known=new Set(entries.keys())
  // Include linked GUI-only slots without exposing them in the client projection.
  for(const [id,entry] of Object.entries(config)) {
    if(!object(entry)) continue
    for(const neighbour of [entry.position_before,entry.position_after]) {
      if(typeof neighbour!=='string' || !neighbour) continue
      if([id,neighbour].some(k=>['__proto__','prototype','constructor'].includes(k))) return null
      entries.set(id,entry)
      if(!entries.has(neighbour)) {
        const value=Object.hasOwn(config,neighbour)?config[neighbour]:{}
        if(!object(value)) return null
        entries.set(neighbour,value)
      }
    }
  }

  // The original stores previous/next neighbours, including hidden fields.
  // Build chains independently of the order of properties in the JSON.
  const next=new Map<string,string>(), previous=new Map<string,string>()
  function connect(a:unknown,b:unknown) {
    if(typeof a==='string' && typeof b==='string' && entries.has(a) && entries.has(b)) {
      next.set(a,b)
      previous.set(b,a)
    }
  }
  for(const [id,entry] of entries) {
    connect(entry.position_after,id)
    connect(id,entry.position_before)
  }
  const slots:string[]=[]
  for(const id of entries.keys()) {
    if(slots.includes(id)) continue
    let head=id
    const seen=new Set<string>()
    while(previous.has(head)) {
      if(seen.has(head)) return null
      seen.add(head)
      head=previous.get(head)!
    }
    let item:string|undefined=head
    while(item && !slots.includes(item)) {
      slots.push(item)
      item=next.get(item)
    }
  }
  const order=slots.filter(id=>known.has(id))
  if(order.length!==mapped.length || slots.length!==entries.size) return null
  let index=0
  const columns=defaults.map(column=>{
    if(!ids[column.key]) return column
    const id=order[index++]!
    const original=mapped.find(c=>ids[c.key]===id)!
    const {width,hidden}=entries.get(id)!
    return {...original,
      width:typeof width==='number' && Number.isInteger(width) && width>=50 && width<=600 ? width : original.width,
      visible:typeof hidden==='boolean' ? !hidden : original.visible,
    }
  })
  if(!columns.some(c=>c.visible)) return null
  const value=columnSettings(columns)
  function merge(request:string) {
    const updated=restoreColumns(request,defaults).filter(c=>ids[c.key])
    const result={...config as Config}
    const moved=updated.some((c,i)=>order[i]!==ids[c.key])
    updated.forEach(column=>{
      const id=ids[column.key]!
      const before=columns.find(c=>c.key===column.key)!
      const entry={...entries.get(id)}
      // Write differences only. Original default widths differ from ours.
      if(before.width!==column.width) entry.width=column.width
      if(before.visible!==column.visible) entry.hidden=!column.visible
      if(Object.keys(entry).length) result[id]=entry
    })
    if(moved) {
      let cursor=0
      const arranged=slots.map(id=>known.has(id)?ids[updated[cursor++]!.key]!:id)
      arranged.forEach((id,i)=>{
        result[id]={...(result[id] as Config),position_after:arranged[i-1]??null,position_before:arranged[i+1]??null}
      })
    }
    return JSON.stringify(result)
  }
  return {value,merge}
}
