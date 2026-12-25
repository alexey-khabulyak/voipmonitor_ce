import { z } from 'zod'
import { templateFilter, templateName, type CdrTemplate, type TemplateValues } from '../../shared/cdrTemplates.ts'
import type { ChartTemplate } from '../../app/lib/chart-templates.ts'
import { auditCriteria } from './native-audit-replay.ts'

const keyName=templateName.refine(s=>!/[<>&\uD800-\uDFFF]/.test(s))
const integer=z.union([z.int(),z.string().regex(/^[0-9]{1,6}$/).transform(Number)]).pipe(z.int().nonnegative())
const digits=/^\+?\d{1,40}$/
const interval=z.strictObject({flast_days:integer.optional(),flast_minutes:integer.optional()})
const modes=['exact','prefix','suffix','contains'] as const
const hours=[1,24,168,720] as const

export function safeName(name:string) {
  const valid=keyName.safeParse(name)
  return valid.success && valid.data===name
}

// CDR RecFilter.Form stores f-prefixed fields. Reuse the audit decoder so a
// template and a historical filter have the same party and match semantics.
export function readCdrTemplate(name:string,raw:string):CdrTemplate|null {
  if(!safeName(name) || raw.length>8192) return null
  let parsed
  try { parsed=JSON.parse(raw) } catch { return null }
  if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)) return null
  const filter=Object.fromEntries(Object.entries(parsed).filter(([,v])=>v!==null && v!==''))
  const {flast_days,flast_minutes,...criteria}=filter
  const span=interval.safeParse({flast_days,flast_minutes})
  if (!span.success) return null
  const minutes=(span.data.flast_days??0)*1440+(span.data.flast_minutes??0)
  const duration=hours.find(n=>n*60===minutes)
  if (!duration) return null
  const items=Object.keys(criteria).length ? auditCriteria(JSON.stringify(criteria)) : []
  if (!items) return null
  const values:TemplateValues={hours:duration,number:'',sip:'all'}
  for(const {field,value,match} of items) {
    if(field==='caller' || field==='called' || field==='number') {
      if(!digits.test(value)) return null
      if(match==='contains') values[field]=value
      else values[field==='caller'?'callerRule':field==='called'?'calledRule':'numberRule']=
        (match==='suffix'?'%':'')+value+(match==='prefix'?'%':'')
    } else if(field==='sourceIp'||field==='destinationIp'||field==='sourcePort'||field==='destinationPort'||field==='sipCode') {
      values[field]=value
    } else return null
  }
  return templateFilter.safeParse(values).success ? {name,values} : null
}

export function encodeCdrTemplate(values:TemplateValues) {
  const {hours:span,number,sip,caller,called,callerRule,calledRule,numberRule,sourceIp,destinationIp,sourcePort,destinationPort,sipCode,...extra}=values
  if(!span || sip!=='all' || Object.keys(extra).length || !templateFilter.safeParse(values).success) return null
  const filter:Record<string,string|number>={flast_minutes:span*60}
  let mode:number|undefined
  for(const [field,plain,rule] of [['number',number,numberRule],['caller',caller,callerRule],['called',called,calledRule]] as const) {
    if(!plain && !rule) continue
    if(plain && rule || field!=='number' && filter.fcallerd_type===0) return null
    const n=plain || rule!.replace(/^%|%$/g,'')
    if(!digits.test(n)) return null
    const match=plain ? 'contains' : rule!.startsWith('%') ? 'suffix' : rule!.endsWith('%') ? 'prefix' : 'exact'
    if(rule && rule.startsWith('%') && rule.endsWith('%')) return null
    const index=modes.indexOf(match)
    if(mode!==undefined && index!==mode) return null
    mode=index
    filter.fcallerd_type=field==='number'?0:1
    filter.fcallerd_search_type=index
    filter[field==='called'?'fcalled':'fcaller']=n
  }
  if(sourceIp || destinationIp) filter.fsipcallerdip_type=1
  if(sourceIp) filter.fsipcallerip=sourceIp
  if(destinationIp) filter.fsipcalledip=destinationIp
  if(sourcePort || destinationPort) filter.fsipcallerdport_type=1
  if(sourcePort) filter.fsipcallerport=sourcePort
  if(destinationPort) filter.fsipcalledport=destinationPort
  if(sipCode) filter.fsipresponse=sipCode
  const raw=JSON.stringify(filter)
  const restored=readCdrTemplate('test',raw)
  return restored && sameValues(values,restored.values) ? raw : null
}

export function sameValues(a:TemplateValues,b:TemplateValues) {
  const ordered=(v:TemplateValues)=>JSON.stringify(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)))
  return ordered(a)===ordered(b)
}

// Global CDR charts have no owner. Only render known aggregate series, never
// expose a custom expression or publish filter/selection data to other users.
const series=z.strictObject({
  chartType:z.literal('TCH_total'),varName:z.literal('s_count_all'),series:z.literal('TCHS_count_all'),
  color:z.string().regex(/^#[0-9a-f]{6}$/i).optional(),sideAxis:z.literal('left'),
  baseType:z.enum(['line','bar']),fill:z.literal(false).optional(),lineType:z.literal('solid').optional(),
  smooth:z.literal(false).optional(),markers:z.literal(false).optional(),trend:z.literal(false).optional(),
  percent:z.literal(false).optional(),perMinute:z.literal(false).optional(),
})
const chart=z.strictObject({
  _typeChart:z.literal('CDR'),chartType:z.literal('TCH_count'),title:z.literal('none').optional(),
  timeAxis:z.enum(['TA_HOURS','TA_QUARTER','TA_5MINUTES','TA_MINUTES']),
  typeTimeInterval:z.enum(['last_24h','last_60m']),filters:z.union([z.strictObject({}),z.tuple([])]).optional(),
  series:z.array(series).length(1),
})
const steps={TA_HOURS:3600,TA_QUARTER:900,TA_5MINUTES:300,TA_MINUTES:60} as const
export function readChartTemplate(name:string,raw:string):ChartTemplate|null {
  if(!safeName(name) || raw.length>8192) return null
  try {
    const cfg=chart.parse(JSON.parse(raw)), row=cfg.series[0]!
    const span=cfg.typeTimeInterval==='last_24h'?24:1, step=steps[cfg.timeAxis]
    if(span*3600/step>180) return null
    return {name,view:{metric:'calls',rtpA:true,rtpB:true,step},filters:{period:{hours:span},number:'',sip:'all'},
      series:[{metric:'calls',axis:'left',type:row.baseType,...row.color?{colours:{value:row.color}}:{}}]}
  } catch { return null }
}

export function encodeChartTemplate(item:ChartTemplate) {
  const {number,sip,period,...extra}=item.filters
  const hours=period.hours
  const series=item.series
  if(number || sip!=='all' || Object.keys(extra).length || item.view.metric!=='calls' ||
    (hours!==1 && hours!==24) || (series && series.length!==1)) return null
  const row=series?.[0]
  if(row && (row.metric!=='calls'||row.axis!=='left'||row.names||row.groups||row.markers||
    row.smooth||row.fill||row.type==='area')) return null
  const step=item.view.step || (hours===1?60:3600)
  const timeAxis=Object.entries(steps).find(([,v])=>v===step)?.[0]
  if(!timeAxis) return null
  const raw=JSON.stringify({_typeChart:'CDR',chartType:'TCH_count',title:'none',timeAxis,
    typeTimeInterval:hours===1?'last_60m':'last_24h',filters:{},
    series:[{chartType:'TCH_total',varName:'s_count_all',series:'TCHS_count_all',
      color:row?.colours?.value ?? '#3377AA',sideAxis:'left',baseType:row?.type ?? 'bar',
      fill:false,lineType:'solid',smooth:false,markers:false,trend:false,percent:false,perMinute:false}]})
  return readChartTemplate(item.name,raw) ? raw : null
}
