import { chartZone as zone } from '../../shared/cdrCharts.ts'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { z } from 'zod'
import { utcInstant, wallTime } from '../../app/utils/time.ts'
import { dashboardWindow, widgetNames, type Dashboard, type Widget } from '../../shared/dashboard.ts'
import { templateName } from '../../shared/cdrTemplates.ts'
import { translate, type UiLanguage } from '../../shared/i18n.ts'
import type { Identity } from '../../shared/access.ts'

const durations = {
  last_5minutes:5, last_15minutes:15, last_30minutes:30, last_60minutes:60, last_120minutes:120, last_180minutes:180,
  last_2hours:120, last_3hours:180, last_6hours:360, last_12hours:720, last_24hours:1440,
  last_48hours:2880, last_72hours:4320, last_2days:2880, last_3days:4320, last_7days:10080,
  last_8days:11520, last_30days:43200,
}
const calendar = ['this_hour','this_day','yesterday','this_week_m','this_week_s','this_month'] as const
const integer = z.union([z.int(),z.string().regex(/^\d{1,6}$/).transform(Number)])
const interval = z.strictObject({
  type:z.enum([...Object.keys(durations),...calendar,'custom']).optional(),
  last_days:integer.optional(), last_minutes:integer.optional(),
  // The documented API ignores absolute bounds, even alongside a relative type.
  from:z.string().optional(), to:z.string().optional(),
}).refine(({type,last_days:days,last_minutes:minutes})=>{
  if (type!=='custom') return days==null && minutes==null
  const length=(days??0)*1440+(minutes??0)
  return (days??0)>=0 && (minutes??0)>=0 && length>0 && length<=31*1440
})
const bit=z.literal([0,1,'0','1',false,true]).transform(v=>v===true || v==='1' || v===1)
export const panelParams=z.strictObject({
  dashboard:templateName, panel:templateName, dashboardId:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  dashboardUserId:z.string().min(1).max(128).optional(),
  panelIndex:integer.pipe(z.int().min(0).max(9)).optional(),
  csv:bit.default(false), inline:bit.default(false),
  width:integer.pipe(z.int().min(320).max(4096)).default(960),
  height:integer.pipe(z.int().min(180).max(4096)).default(480),
  timezone:zone.optional(),os_timezone:zone.optional(),timeInterval:interval.optional(),
}).refine(p=>p.csv || p.width*p.height<=8388608)
export type PanelParams=z.infer<typeof panelParams>

// A layout's key is (owner, name). Keep the identifier stable across edits
// without writing a migration or exposing another user's private layout count.
export function dashboardKeyId(owner:string,name:string) {
  return createHash('sha256').update(JSON.stringify([owner,name])).digest('hex')
}

type Saved = {name:string,layout:Dashboard,global:boolean,dashboardId:string}
export function selectPanel(visible:Saved[], user:Identity, p:PanelParams) {
  const matches=visible.flatMap(saved=>{
    if (p.dashboard!==saved.name || (p.dashboardId && p.dashboardId!==saved.dashboardId) ||
      (p.dashboardUserId && (saved.global || p.dashboardUserId!==user.id))) return []
    return saved.layout.items.flatMap((item,i)=>{
      if (p.panelIndex!=null && p.panelIndex!==i) return []
      const language=(['en','ru'] as UiLanguage[]).find(lang=>translate(lang,widgetNames[item.id])===p.panel)
      return language ? [{item,language,layout:saved.layout}] : []
    })
  })
  if (!matches.length) throw createError({statusCode:404})
  if (matches.length!==1) throw createError({statusCode:409})
  const result=matches[0]!
  if (!panelAccess(user,result.item.id)) throw createError({statusCode:403})
  return result
}

export function panelAccess(user:Identity, id:Widget) {
  return (id!=='chart' || user.grants.includes('charts')) &&
    (id!=='register' || user.grants.includes('registrations'))
}

const iso=(ms:number)=>new Date(ms).toISOString().slice(0,19)+'Z'
export function panelWindow(period:Dashboard['period'], interval:PanelParams['timeInterval'], zone:string, now:number) {
  const type=interval?.type
  if (!type) {
    if (!('hours' in period)) throw createError({statusCode:400,statusMessage:'Relative interval required'})
    return dashboardWindow(period,now)
  }
  const end=(Math.floor(now/1000)+1)*1000
  if (type==='custom' || Object.hasOwn(durations,type)) {
    const minutes=type==='custom' ? (interval?.last_days??0)*1440+(interval?.last_minutes??0)
      : durations[type as keyof typeof durations]
    return {from:iso(end-minutes*60000),to:iso(end)}
  }
  const local=new Date(wallTime(now,zone)+'Z')
  if (type==='this_hour') {
    const elapsed=local.getUTCMinutes()*60+local.getUTCSeconds()
    return {from:iso(end-(elapsed+1)*1000),to:iso(end)}
  }
  local.setUTCHours(0,0,0,0)
  const midnight=()=>utcInstant(local.toISOString().slice(0,19),zone)
  try {
    const to=type==='yesterday'?midnight():iso(end)
    if (type==='yesterday') local.setUTCDate(local.getUTCDate()-1)
    if (type==='this_month') local.setUTCDate(1)
    if (type==='this_week_m' || type==='this_week_s')
      local.setUTCDate(local.getUTCDate()-(local.getUTCDay()+(type==='this_week_m'?6:0))%7)
    return {from:midnight(),to}
  } catch { throw createError({statusCode:400,statusMessage:'Ambiguous local midnight'}) }
}
