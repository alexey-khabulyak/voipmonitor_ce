import type { CallIdField } from './cdr-extra.ts'
import { sql, type Kysely, type SqlBool } from 'kysely'
import { z } from 'zod'
import type { Schema } from './db.ts'
import { nativeUsername } from '../../shared/access.ts'
import { dotted, ipNumber } from '../../shared/ipRanges.ts'
import { codecName } from '../../shared/cdr.ts'
import { lossPercent } from '../../shared/rtcp.ts'
import { parseRules, validPattern } from '../../shared/cdrRules.ts'
import { applyRules, matches } from './rule-sql.ts'
import { webCallIdMatch } from './web-call-lookup.ts'
import { webMatch } from './web-api.ts'

// The CDR HTTP API expresses MOS in points, jitter in ms and RTCP loss in percent.
const sides=['a','b'] as const
const thresholds={
  fmosf1:['mos_f1_mult10',10,'fmos_callerd_type'],
  fmosf2:['mos_f2_mult10',10,'fmos_callerd_type'],
  fmosadapt:['mos_adapt_mult10',10,'fmos_callerd_type'],
  frtcp_maxjitter:['rtcp_maxjitter',1,'frtcp_jitter_callerd_type'],
  frtcp_avgjitter:['rtcp_avgjitter_mult10',10,'frtcp_jitter_callerd_type'],
  frtcp_maxfr:['rtcp_maxfr',256/100,'frtcp_fr_callerd_type'],
  frtcp_avgfr:['rtcp_avgfr_mult10',2560/100,'frtcp_fr_callerd_type'],
} as const
// Form field, corresponding CDR column per side, and stored units per display unit.
const qualityRanges={
  fdelay_sum:['delay_sum',1],fdelay_avg:['delay_avg_mult100',100],
  fjitter_max:['maxjitter',1],fjitter_avg:['avgjitter_mult10',10],
  fmos_min:['mos_min_mult10',10],fmos_f1_avg:['mos_f1_mult10',10],
  fmos_f2_avg:['mos_f2_mult10',10],fmos_adapt_avg:['mos_adapt_mult10',10],
  fpacket_loss_perc:['packet_loss_perc_mult1000',1000],
} as const
const distributions=[
  {prefix:'floss',field:'sl',strict:'floss_strict',buckets:[1,2,3,4,5,6,7,8,9,10]},
  {prefix:'f_d',field:'d',strict:'f_d_strict',buckets:[50,70,90,120,150,200,300]},
] as const
const metrics=[
  ...Object.keys(thresholds).flatMap(name=>[name,name+'_called']),
  ...new Set(Object.values(thresholds).map(([, ,mode])=>mode)),
  ...Object.keys(qualityRanges).flatMap(name=>
    ['_callerd_type','_ge','_lt','_ge_called','_lt_called'].map(suffix=>name+suffix)),
  ...distributions.flatMap(d=>d.buckets.map(n=>d.prefix+n)),
]
// GUI 26.10 keeps the aggregate RTCP values on the sensor's scale.
// In particular, rtcp_avgfr is not the percentage displayed for each side.
const scales={
  jitter:10,mos_min:10,packet_loss_perc:1000,delay_avg:100,rtcp_avgfr:10,rtcp_avgjitter:10,
  a_avgjitter:10,b_avgjitter:10,a_packet_loss_perc:1000,b_packet_loss_perc:1000,
  a_delay_avg:100,b_delay_avg:100,
} as const
const scaledFields=Object.entries(scales).map(([field,scale])=>({field,scale,raw:field+'_mult'+scale}))
const mediaColumns=[
  ...scaledFields.map(({raw})=>raw),'lost','delay_sum','delay_cnt',
  ...sides.flatMap(side=>['index','saddr','maxjitter','delay_sum','delay_cnt'].map(field=>side+'_'+field)),
].map(col=>sql<number|null>`${sql.ref('c.'+col)}`.as(col))
const listingCodecs=new Map([[0,'G.711u'],[8,'G.711a'],[18,'G729']])

const qualityColumns=sides.flatMap(side=>[
  ...Object.values(thresholds).map(([field])=>field),
  ...distributions.flatMap(d=>d.buckets.map(n=>d.field+n)),
].map(field=>{
  const col=`${side}_${field}` as const
  return sql<number|null>`${sql.ref('c.'+col)}`.as(col)
}))
const flag=z.literal([0,1,'0','1',false,true,'false','true']).transform(v=>v===true||v==='true'||v===1||v==='1')
const decimal=z.union([z.number(),z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)]).pipe(z.number().nonnegative().max(4294967295))
const uint=decimal.pipe(z.int())
const date=z.string().transform(s=>s.replace(' ','T')).pipe(z.iso.datetime({local:true,precision:0}))
  .transform(s=>s.slice(0,19).replace('T',' '))
const text=z.string().min(1).max(255)
const sort=z.array(z.strictObject({
  property:z.enum(['ID','calldate','callend','caller','called','duration','connect_duration','progress_time','lastSIPresponseNum','id_sensor','sipcallerip','sipcalledip']),
  direction:z.enum(['ASC','DESC']),
})).min(1).max(4)
const order=z.preprocess(v=>{
  if(typeof v!=='string') return v
  try {return JSON.parse(v)} catch {return null}
},sort)
const partyMode=z.literal(['0','1',0,1]).transform(Number).default(0)
const metricSchema=z.strictObject(Object.fromEntries(metrics.map(name=>
  [name,(name.endsWith('_callerd_type')?partyMode:decimal).optional()])))
const numberMode=z.literal(['0','1','2','3','4',0,1,2,3,4]).transform(Number).default(0)
const streamCounts={missing:[0],zero_one:[0,1],exists:[1,2],one_way:[1],two_way:[2]} as const
const codecList=z.union([uint.transform(String),z.string()])
  .pipe(z.string().regex(/^\d{1,4}(,\d{1,4}){0,31}$/))
  .transform(v=>v.split(',').map(Number))
const byeCodes=z.union([uint.transform(String),z.string()])
  .pipe(z.string().regex(/^(?:2|10[0-9]|110)(?:,(?:2|10[0-9]|110)){0,11}$/))
  .transform(v=>v.split(',').map(Number))
const codeMask=/^([1-6]\d{0,2})(?:%|X{1,2})$/
const sipResponses=z.union([uint.pipe(z.int().min(100).max(699)).transform(String),text])
  .refine(input=>parseRules(input)?.every(({value,regex})=>{
    if(regex || /[\p{Cc}]/u.test(value)) return false
    if(/^[1-6]\d{2}$/.test(value)) return true
    if(codeMask.test(value)) return value.endsWith('%') || value.length===3
    // A phrase is matched against the complete last response, not the SIP history.
    return /^(?:[1-6]\d{2} \S|%.*\p{L})/u.test(value)
  })===true)

const listing=z.strictObject({
  module:z.literal('CDR'),task:z.literal('LISTING'),
  fdatefrom:date.optional(),fdateto:date.optional(),fcaller:text.optional(),fcalled:text.optional(),
  fcallerd_search_type:numberMode,
  fcallerd_type:partyMode,fcallerd_domain_type:partyMode,fsipcallerdip_type:partyMode,
  fcallername:text.optional(),fab_ua_type:partyMode,fa_ua:text.optional(),fb_ua:text.optional(),
  fab_saddr_type:partyMode,fa_saddr:z.ipv4().optional(),fb_saddr:z.ipv4().optional(),
  fcaller_domain:text.optional(),fcalled_domain:text.optional(),fcallid:text.optional(),
  fsipcallerip:z.ipv4().optional(),fsipcalledip:z.ipv4().optional(),
  fsipresponse:sipResponses.optional(),
  fwho_hangup:z.literal([1,2,'1','2']).transform(v=>Number(v)===1?'caller' as const:'callee' as const).optional(),
  fbye:flag.optional(),fbye_code:byeCodes.optional(),
  fdurationgt:decimal.optional(),fdurationlt:decimal.optional(),
  fconnect_durationgt:decimal.optional(),fconnect_durationlt:decimal.optional(),
  fpddgt:decimal.optional(),fpddlt:decimal.optional(),
  fringinggt:decimal.optional(),fringinglt:decimal.optional(),
  fsensor_id:uint.pipe(z.int().max(65535)).optional(),
  frtp_port:uint.pipe(z.int().min(1).max(65535)).optional(),
  frtp_streams_ge:uint.pipe(z.int().min(1).max(99)).optional(),
  frtp_stream_packets_ge:uint.pipe(z.int().min(1).max(99999)).optional(),
  frtp_stream_packets_le:uint.pipe(z.int().min(1).max(99999)).optional(),
  frtp_state:z.enum(['missing','zero_one','exists','one_way','two_way']).optional(),
  fone_way:flag.optional(),fmissing_rtp:flag.optional(),
  fcodec:codecList.optional(),fexclude_codec:codecList.optional(),
  suppress_results:z.literal(['0','1',0,1]).transform(Number).default(0),
  page:uint.pipe(z.int().min(1).max(1000001)).default(1),start:uint.pipe(z.int().max(1000000)).optional(),
  limit:uint.pipe(z.int().min(1).max(500)).default(100),sort:order.optional(),
  floss_strict:flag.default(false),f_d_strict:flag.default(false),
  quality:metricSchema,
}).refine(p=>p.fcallerd_search_type!==4 || [p.fcaller,p.fcalled].every(s=>s==null||validPattern(s)))
  .refine(v=>!!(v.fdatefrom||v.fdateto)).refine(v=>(!v.fdatefrom || !v.fdateto || v.fdatefrom<=v.fdateto) && (v.start??(v.page-1)*v.limit)<=1000000)
export const webCdrRequest=z.preprocess(input=>{
  if (!input || typeof input!=='object' || Array.isArray(input) || !('task' in input)) return input
  if ('quality' in input) return null
  const rest={...input} as Record<string,unknown>, quality:Record<string,unknown>={}
  for(const name of metrics) if(Object.hasOwn(rest,name)) {
    quality[name]=rest[name]
    delete rest[name]
  }
  return {...rest,quality}
},z.union([listing,z.strictObject({module:z.literal('bypass_login'),user:nativeUsername,pass:z.string().min(1).max(128)})]))

function partyMatch(field:'c.caller'|'c.called',value:string,mode:number) {
  if(mode===4) return matches(sql.ref(field),{regex:true,exclude:false,value})
  const prefix=mode===2||mode===3?'%':''
  const suffix=mode===1||mode===3?'%':''
  return webMatch(field,prefix+value+suffix)
}

export function webCdrSelection(db:Kysely<Schema>,p:z.infer<typeof listing>,idField:CallIdField = 'n.fbasename') {
  let q=db.selectFrom('cdr as c')
  if(p.fdatefrom) q=q.where('c.calldate','>=',p.fdatefrom)
  if(p.fdateto) q=q.where('c.calldate','<=',p.fdateto)
  // GUI 26.10 disables the second input in "Caller or Called" mode.
  // Each pair has its own switch. Keep the OR inside that pair's WHERE clause.
  function pair(mode:number,a:string|undefined,b:string|undefined,
    match:(side:'a'|'b',value:string)=>ReturnType<typeof partyMatch>) {
    if(mode===0) {
      if(a) q=q.where(eb=>eb.or([match('a',a),match('b',a)]))
    } else {
      if(a) q=q.where(match('a',a))
      if(b) q=q.where(match('b',b))
    }
  }
  pair(p.fcallerd_type,p.fcaller,p.fcalled,(s,v)=>
    partyMatch(s==='a'?'c.caller':'c.called',v,p.fcallerd_search_type))
  pair(p.fcallerd_domain_type,p.fcaller_domain,p.fcalled_domain,(s,v)=>
    webMatch(s==='a'?'c.caller_domain':'c.called_domain',v))
  pair(p.fsipcallerdip_type,p.fsipcallerip,p.fsipcalledip,(s,v)=>
    sql<boolean>`${sql.ref(s==='a'?'c.sipcallerip':'c.sipcalledip')} = ${ipNumber(v)}`)
  pair(p.fab_saddr_type,p.fa_saddr,p.fb_saddr,(s,v)=>
    sql<boolean>`${sql.ref(s==='a'?'c.a_saddr':'c.b_saddr')} = ${ipNumber(v)}`)
  pair(p.fab_ua_type,p.fa_ua,p.fb_ua,(s,v)=>{
    const agents=db.selectFrom('cdr_ua as u').select('u.id').where(webMatch('u.ua',v))
    return sql<boolean>`${sql.ref(s==='a'?'c.a_ua_id':'c.b_ua_id')} in ${agents}`
  })
  if(p.fcallername) q=q.where(webMatch('c.callername',p.fcallername))
  if(p.fcallid) {
    q=q.where(webCallIdMatch(idField,p.fcallid))
    if(p.fdatefrom) q=q.where(sql<boolean>`n.calldate >= ${p.fdatefrom}`)
    if(p.fdateto) q=q.where(sql<boolean>`n.calldate <= ${p.fdateto}`)
  }
  if(p.fsipresponse) q=q.where(applyRules(p.fsipresponse,rule=>{
    const prefix=codeMask.exec(rule.value)?.[1]??rule.value
    if(/^[1-6]\d{2}$/.test(prefix)) return sql<SqlBool>`c.lastSIPresponseNum = ${Number(prefix)}`
    if(/^[1-6]\d?$/.test(prefix)) {
      const first=Number(prefix.padEnd(3,'0')),last=Number(prefix.padEnd(3,'9'))
      return sql<SqlBool>`c.lastSIPresponseNum between ${first} and ${last}`
    }
    return sql<SqlBool>`exists (select 1 from cdr_sip_response as sr
      where sr.id = c.lastSIPresponse_id and ${matches(sql`sr.lastSIPresponse`,rule)})`
  }))
  if(p.fwho_hangup) q=q.where('c.whohanged','=',p.fwho_hangup)
  if(p.fbye) q=q.where('c.bye','=',1)
  if(p.fbye_code) q=q.where('c.bye','in',p.fbye_code)
  for(const [field,min,max] of [
    ['c.duration',p.fdurationgt,p.fdurationlt],
    ['c.connect_duration',p.fconnect_durationgt,p.fconnect_durationlt],
    ['c.progress_time',p.fpddgt,p.fpddlt],
  ] as const) {
    if(min!=null) q=q.where(field,'>=',min)
    if(max!=null) q=q.where(field,'<',max)
  }
  // Promote the unsigned sensor counters before subtracting. A missing time stays NULL.
  const ringing=sql<number>`(cast(c.duration as decimal(20,6)) - c.connect_duration - c.progress_time)`
  if(p.fringinggt!=null) q=q.where(ringing,'>=',p.fringinggt)
  if(p.fringinglt!=null) q=q.where(ringing,'<',p.fringinglt)
  if(p.fsensor_id!=null) q=q.where('c.id_sensor','=',p.fsensor_id)
  const {frtp_port:port,frtp_streams_ge:minStreams,frtp_stream_packets_ge:large,frtp_stream_packets_le:small}=p
  if(port!=null || minStreams!=null || large!=null || small!=null) q=q.where(eb=>{
    const all=eb.selectFrom('cdr_rtp as r').select('r.cdr_ID')
      .whereRef('r.cdr_ID','=','c.ID').whereRef('r.calldate','=','c.calldate')
    const conditions=[]
    if(port!=null) conditions.push(eb.exists(all.where('r.sport','=',port)))
    // VG-1052: the shortest and longest streams may differ. The port check
    // selects calls, so the aggregates still cover all streams of the CDR.
    if(minStreams!=null || large!=null || small!=null) {
      let grouped=all.groupBy(['r.cdr_ID','r.calldate'])
      if(minStreams!=null) grouped=grouped.having(sql<number>`count(*)`,'>=',minStreams)
      if(large!=null) grouped=grouped.having(sql<number>`max(r.received)`,'>=',large)
      if(small!=null) grouped=grouped.having(sql<number>`min(r.received)`,'<=',small)
      conditions.push(eb.exists(grouped))
    }
    return eb.and(conditions)
  })
  const streams=sql<number>`((c.a_index is not null) + (c.b_index is not null))`
  for(const state of [p.frtp_state,p.fone_way&&'one_way',p.fmissing_rtp&&'missing'] as const) {
    if(state) q=q.where(streams,'in',streamCounts[state])
  }
  if(p.fcodec) q=q.where('c.payload','in',p.fcodec)
  if(p.fexclude_codec) q=q.where('c.payload','not in',p.fexclude_codec)
  for(const [name,[field,scale,mode]] of Object.entries(thresholds)) {
    const separate=p.quality[mode]===1
    const op=mode==='fmos_callerd_type' ? sql`<=` : sql`>=`
    const legs=sides.flatMap(side=>{
      const value=p.quality[separate && side==='b'?name+'_called':name]
      // GUI 26.10 skips a zero single threshold only in the separate-side form.
      if(value==null || (separate && value===0)) return []
      const limit=mode==='frtcp_fr_callerd_type' ? Math.round(value*scale) : value*scale
      return [sql<boolean>`${sql.ref('c.'+side+'_'+field)} ${op} ${limit}`]
    })
    if(legs.length) q=q.where(eb=>separate?eb.and(legs):eb.or(legs))
  }
  for(const [name,[field,scale]] of Object.entries(qualityRanges)) {
    const separate=p.quality[name+'_callerd_type']===1
    const legs=sides.flatMap(side=>{
      const suffix=separate && side==='b'?'_called':''
      const min=p.quality[name+'_ge'+suffix],max=p.quality[name+'_lt'+suffix]
      if(min==null && max==null) return []
      const column=sql.ref('c.'+side+'_'+field)
      // Scale the parameters in MySQL so fractional percentages retain their decimal boundaries.
      const bounds=[]
      if(min!=null) bounds.push(sql`${column} >= ${min} * ${scale}`)
      if(max!=null) bounds.push(sql`${column} < ${max} * ${scale}`)
      return [sql<boolean>`(${sql.join(bounds,sql` and `)})`]
    })
    // Both bounds must hold on the same side, even in Caller or Called mode.
    if(legs.length) q=q.where(eb=>separate?eb.and(legs):eb.or(legs))
  }
  for(const {prefix,field,strict,buckets} of distributions) {
    // GUI 26.10 counts loss runs up to the selected length, but delay
    // buckets from the selected threshold upwards. Never sum across legs.
    const predicates=buckets.flatMap((bucket,i)=>{
      const count=p.quality[prefix+bucket]
      if(count==null) return []
      const range=p[strict]?[bucket]:field==='sl'?buckets.slice(0,i+1):buckets.slice(i)
      const legs=sides.map(side=>{
        const columns=range.map(n=>sql.ref('c.'+side+'_'+field+n))
        return sql<boolean>`(${sql.join(columns,sql` + `)}) >= ${count}`
      })
      return [sql<boolean>`(${sql.join(legs,sql` or `)})`]
    })
    if(predicates.length) q=q.where(eb=>p[strict]?eb.and(predicates):eb.or(predicates))
  }
  // Counting a broad listing needs no per-row CDR detail lookup unless
  // the filter itself uses the joined Call-ID.
  let joined=q.leftJoin('cdr_next as n',j=>j.onRef('c.ID','=','n.cdr_ID').onRef('c.calldate','=','n.calldate'))
  const total=(p.fcallid ? joined : q).select(sql<number>`count(*)`.as('total'))
  for (const item of p.sort??[{property:'calldate',direction:'DESC'}])
    joined=joined.orderBy(sql.ref('c.'+item.property),item.direction==='DESC'?'desc':'asc')
  const rows=joined.leftJoin('cdr_ua as ua','ua.id','c.a_ua_id').leftJoin('cdr_ua as ub','ub.id','c.b_ua_id')
    .leftJoin('cdr_sip_response as response','response.id','c.lastSIPresponse_id')
    .select(['ua.ua as a_ua','ub.ua as b_ua','response.lastSIPresponse','c.callername','c.first_rtp_time','c.progress_time',
      'c.whohanged','c.bye','c.sighup','c.lastSIPresponse_id','c.a_ua_id','c.b_ua_id','n.cdr_ID',
      'c.a_mos_min_mult10','c.b_mos_min_mult10','c.a_rtcp_loss','c.b_rtcp_loss',
      sql<number|null>`c.a_payload`.as('a_payload'),
      sql<number|null>`c.a_received`.as('a_received'),
      sql<number|null>`c.a_lost`.as('a_lost'),
      sql<number|null>`c.b_payload`.as('b_payload'),
      sql<number|null>`c.b_received`.as('b_received'),
      sql<number|null>`c.b_lost`.as('b_lost'),
      'c.ID','c.calldate','c.callend','c.caller','c.called','c.caller_domain','c.called_domain',
    'c.id_sensor','c.sipcallerip','c.sipcalledip','c.duration','c.connect_duration','c.lastSIPresponseNum',
    'c.payload',sql.ref<string|null>(idField).as('callId')])
    .select(qualityColumns).select(mediaColumns)
    .orderBy('c.ID','desc').limit(p.limit).offset(p.start??(p.page-1)*p.limit)
  return {total,rows}
}

function listingTime(value:number|null) {
  if(value==null) return null
  const n=Math.floor(value)
  return [...(n>=3600?[Math.floor(n/3600)]:[]), Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,'0')).join(':')
}

export function webCdrResult(row:Record<string,string|number|null> & {
  duration:number|null, connect_duration:number|null, sipcallerip:number|null, sipcalledip:number|null
}) {
  const values:Record<string,string|number|null>={}
  for(const [name,value] of Object.entries(row)) {
    if(name!=='callId') values[name]=value==null?null:String(value)
  }
  for(const key of ['sipcallerip','sipcalledip'] as const) {
    const ip=row[key]
    values[key]=ip==null?null:dotted(ip)
  }
  for(const key of ['duration','connect_duration'] as const) {
    values['_'+key]=values[key]??null
    values[key]=listingTime(row[key])
  }
  if('calldate' in row) values._sql_calldate=values.calldate??null
  if('lastSIPresponse' in row) values.sipresponse=values.lastSIPresponse??null
  // GUI 26.10 excludes PDD from ringing_time. A missing measurement is distinct from zero.
  if('progress_time' in row) {
    const {duration,connect_duration,progress_time}=row
    values.ringing_time=duration==null || connect_duration==null || progress_time==null
      ? null : duration-connect_duration-Number(progress_time)
  }
  for(const {field,scale,raw} of scaledFields) {
    if(raw in row) values[field]=row[raw]==null?null:Number(row[raw])/scale
  }
  for(const side of sides) {
    const source=side+'_saddr',payload=side+'_payload'
    if(source in row) values[source]=row[source]==null?null:dotted(Number(row[source]))
    if(payload in row) {
      const id=row[payload]==null?null:Number(row[payload])
      values[side+'_codec']=id==null||id<0?null:listingCodecs.get(id)??codecName(id)
    }
    for(const field of ['mos_f1','mos_f2','mos_adapt','mos_min']) {
      const key=side+'_'+field
      if(key+'_mult10' in row) {
        const value=row[key+'_mult10']
        values[key]=value==null?null:(Number(value)/10).toFixed(1)
      }
    }
    for(const field of ['maxjitter','avgjitter','maxfr','avgfr']) {
      const key=side+'_rtcp_'+field
      const average=field.startsWith('avg')
      const raw=average?key+'_mult10':key
      if(!(raw in row)) continue
      const value=row[raw]
      if(value==null) { values[key]=null; continue }
      const n=Number(value)/(average?10:1)
      values[key]=field.endsWith('fr')?Number(lossPercent(n).toFixed(1)):n
    }
  }
  return values
}
