import { z } from 'zod'
import type { Identity } from '../../shared/access.ts'
import { preferenceKeys, type PreferenceKey } from '../../shared/preferences.ts'
import { type JournalColumn, columnSettings, cdrColumnsFor, restoreColumns } from '../../app/utils/cdrColumns.ts'
import { liveColumns } from '../../app/utils/liveList.ts'

export const preferenceUpdate = z.strictObject({
  account:z.string(), masked:z.boolean(), key:z.enum(preferenceKeys),
  revision:z.int().nonnegative(), value:z.string().max(4096),
})

export function preferenceScope(user:Identity,kind:PreferenceKey) {
  if(user.pending || !user.id) return null
  if((kind==='csvSeparator'||kind==='confirmClose') && user.provider!=='voipmonitor') return null
  if(kind==='cdrColumns' && (user.nativeActions?.simpleCdr || !user.grants.includes('calls'))) return null
  if(kind==='liveColumns' && !user.grants.includes('live')) return null
  const masked = !!user.numberMask && (kind==='cdrColumns' || kind==='liveColumns')
  return {owner:user.id,kind,masked}
}

const timeZones=new Set(['UTC',...Intl.supportedValuesOf('timeZone')])
export function preferenceValue(user:Identity,kind:PreferenceKey,value:string) {
  if(kind==='csvSeparator') return value==='comma'||value==='semicolon' ? value : null
  if(kind==='confirmClose') return value==='1'||value==='0' ? value : null
  if(kind==='language') return value==='en'||value==='ru' ? value : null
  if(kind==='timeZone') return timeZones.has(value) ? value : null

  // Rebuild from permitted fields on every read, e.g. after a group change.
  return columnSettings(restoreColumns(value,preferenceColumns(user,kind)))
}

export function preferenceColumns(user:Identity,kind:'cdrColumns'|'liveColumns'):JournalColumn[] {
  return kind==='liveColumns' ? liveColumns(!!user.numberMask) : cdrColumnsFor(user)
}
