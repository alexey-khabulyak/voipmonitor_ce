import { readFileSync, statSync } from 'node:fs'
import { nativeCdrPeriod, type NativeCdrPeriod } from '../../shared/nativeCdrPeriod.ts'

// Accept literal declarations written by the GUI. Never execute configuration.php
// or forward its other settings, paths or parse errors to the client.
export function parseCdrPeriod(source:string):NativeCdrPeriod|null {
  const values=new Map<string,string>()
  let block=false
  for(const raw of source.split(/\r?\n/)) {
    const line=raw.trim()
    if(block) { if(line.includes('*/')) block=false; continue }
    if(line.startsWith('/*')) { block=!line.includes('*/'); continue }
    if(!/^define\s*\(\s*['"]DEFAULT_CDR_(TYPE_)?INTERVAL['"]/i.test(line)) continue
    const match=/^define\s*\(\s*(['"])DEFAULT_CDR_(TYPE_INTERVAL|INTERVAL)\1\s*,\s*(?:(['"])([a-z0-9_]+)\3|(\d+))\s*\)\s*;\s*(?:\/\/.*|#.*)?$/.exec(line)
    if(!match || values.has(match[2]!)) return null
    values.set(match[2]!,match[4]??match[5]!)
  }
  return values.size ? nativeCdrPeriod(values.get('TYPE_INTERVAL'),values.get('INTERVAL')) : null
}

// TIMEZONE is a site setting in configuration.php. Only consume literal,
// unambiguous declarations, without running PHP or changing the server zone.
export function parseGuiTimeZone(source:string) {
  let zone:string|undefined,block=false
  for(const raw of source.split(/\r?\n/)) {
    const line=raw.trim()
    if(block) { if(line.includes('*/')) block=false; continue }
    if(line.startsWith('/*')) { block=!line.includes('*/'); continue }
    if(!/^define\s*\(\s*['"]TIMEZONE['"]/i.test(line)) continue
    const literal=/^define\s*\(\s*(['"])TIMEZONE\1\s*,\s*(['"])([A-Za-z0-9_+./-]+)\2\s*\)\s*;\s*(?:\/\/.*|#.*)?$/.exec(line)
    if(zone || !literal) return null
    zone=literal[3]
  }
  if(!zone) return null
  return zone==='UTC' || Intl.supportedValuesOf('timeZone').includes(zone) ? zone : null
}

let siteZone:string|null|undefined
export function configuredGuiTimeZone() {
  if(siteZone!==undefined) return siteZone
  const path=process.env.VOIPUI_GUI_CONFIG
  if(!path) return null
  try {
    const stat=statSync(path)
    if(stat.isFile() && stat.size<=1024*1024) return siteZone=parseGuiTimeZone(readFileSync(path,'utf8'))
  } catch { /* No PHP configuration or paths in logs. */ }
  return siteZone=null
}

const stock:NativeCdrPeriod={type:'specified_days',days:0}
let cached:NativeCdrPeriod|undefined
export function configuredCdrPeriod() {
  if(cached) return cached
  const path=process.env.VOIPUI_GUI_CONFIG
  if(!path) return stock
  try {
    const stat=statSync(path)
    if(stat.isFile() && stat.size<=1024*1024) {
      const parsed=parseCdrPeriod(readFileSync(path,'utf8'))
      if(parsed) return cached=parsed
    }
  } catch { /* No exception details from the GUI configuration in logs. */ }
  console.warn('Cannot read GUI CDR interval from VOIPUI_GUI_CONFIG. Using the stock start of day.')
  return cached=stock
}
