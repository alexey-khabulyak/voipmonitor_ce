import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import { webCallConditions } from '../server/utils/web-call-lookup.ts'
import { webCdrResult, webCdrRequest, webCdrSelection } from '../server/utils/web-cdr.ts'
import type { Schema } from '../server/utils/db.ts'

const db=new Kysely<Schema>({dialect:{
  createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
  createIntrospector:db=>new MysqlIntrospector(db),createQueryCompiler:()=>new MysqlQueryCompiler(),
}})
const listing={module:'CDR',task:'LISTING'}
test('session LISTING uses bound values, the composite CDR key, numeric filters and whitelisted sort',()=>{
  const p=webCdrRequest.parse({...listing,fdatefrom:'2026-01-01T00:00:00',fcaller:'%10_',fcalled:'201',
    fcallerd_type:'0',fmosf1:'4.3',floss10:7,f_d50:'2',fsipcallerip:'10.0.0.1',fcodec:'0,8',page:'2',limit:'25',
    sort:'[{"property":"duration","direction":"ASC"}]'})
  assert.equal(p.module,'CDR')
  if(p.module!=='CDR') throw Error()
  const {rows,total}=webCdrSelection(db,p)
  const {sql,parameters}=rows.compile()
  assert.match(sql,/fbasename/)
  assert.doesNotMatch(sql,/custom_header__Call-ID/)
  const explicit=webCdrSelection(db,{...p,fcallid:'aB/C@test'},'n.custom_header__Call-ID')
  assert.match(explicit.rows.compile().sql,/custom_header__Call-ID/)
  assert.match(explicit.total.compile().sql,/custom_header__Call-ID/)
  assert.match(sql,/calldate.*=.*calldate.*like .* or .*called/)
  assert.match(sql,/a_mos_f1_mult10.*b_sl10.*a_d50.*order by .*duration.* asc/)
  assert.ok(parameters.includes('%10!_') && parameters.includes(43) && parameters.includes(167772161))
  assert.deepEqual(parameters.slice(-2),[25,25])
  assert.doesNotMatch(total.compile().sql,/limit|order by/)
})
test('LISTING keeps a one-sided range and only joins cdr_next for counts filtered by Call-ID',()=>{
  const p=webCdrRequest.parse({...listing,fdateto:'2026-03-01T10:00:00'})
  if(p.module!=='CDR') throw Error()
  const plain=webCdrSelection(db,p)
  assert.doesNotMatch(plain.total.compile().sql,/cdr_next|>=/)
  assert.match(plain.rows.compile().sql,/left join .*cdr_next/)
  const matched=webCdrSelection(db,{...p,fcallid:'aB/C@test '})
  for (const q of [matched.total.compile(),matched.rows.compile()]) {
    const sql=q.sql.replaceAll('`','')
    assert.match(sql,/n.fbasename = \? and cast\(cast\(n.fbasename as char\) as binary\)/)
    assert.match(sql,/n.calldate <= \?/)
    assert.doesNotMatch(sql,/hex\(|custom_header|>=/)
    assert.equal(q.parameters.filter(p=>p==='aB/C@test ').length,2)
  }
})

test('HTTP API keeps exact Call-ID matches, both dates, and unrestricted archive IDs',()=>{
  const callId='aB/C@test '
  const compile=(selector:Parameters<typeof webCallConditions>[1],media=false)=>{
    let q=db.selectFrom('cdr as c').select('c.ID')
    for (const filter of webCallConditions('n.fbasename',selector,media)) q=q.where(filter)
    const {sql,parameters}=q.compile()
    return {sql:sql.replaceAll('`',''),parameters}
  }
  const today=compile({callId},true)
  for(const name of ['c','n']) {
    assert.ok(today.sql.includes(name+'.calldate >= utc_date()'))
    assert.ok(today.sql.includes(name+'.calldate < utc_date() + interval 1 day'))
  }
  assert.doesNotMatch(compile({},true).sql,/where/)
  assert.doesNotMatch(compile({callId}).sql,/calldate/)
  assert.doesNotMatch(compile({calldate:'2026-12-01'},true).sql,/n\.calldate|utc_date/)
  assert.deepEqual(compile({callId,calldate:'2026-12-01'},true).parameters,[callId,callId,
    '2026-12-01 00:00:00','2026-12-01 23:59:59.999999','2026-12-01 00:00:00','2026-12-01 23:59:59.999999'])
  const date='2026-12-01 10:11:12.123456'
  assert.deepEqual(compile({callId,calldate:date},true).parameters,[callId,callId,date,date])
  assert.deepEqual(compile({callId,cidInterval:60}).parameters,[callId,callId,-60,-60])
  assert.deepEqual(compile({callId,startTime:date}).parameters,[callId,callId,date,date])
  assert.deepEqual(compile({startTime:date}).parameters,[date])
  assert.doesNotMatch(compile({callId:'телефон'}).sql,/n.fbasename = \?/)
})

test('session API rejects missing login, malformed selectors, impossible dates and arbitrary sort fields',()=>{
  assert.ok(webCdrRequest.safeParse({module:'bypass_login',user:'reader',pass:'demo'}).success)
  assert.ok(!webCdrRequest.safeParse({module:'bypass_login'}).success)
  for(const extra of [{fdatefrom:'2026-02-29T00:00:00'},{limit:501},{start:-1},{fsipcallerip:'127.0.0.256'},
    {fcodec:'8,9 OR'},{fcallerd_type:2},{floss11:0},{sort:[{property:'sql',direction:'ASC'}]},{task:'DELETE'}])
    assert.equal(webCdrRequest.safeParse({...listing,fdatefrom:'2026-01-01T00:00:00',...extra}).success,false)
})

test('LISTING results preserve bigint keys, dotted IPs, durations and null values',()=>{
  const base={ID:'9007199254740993',duration:3601,connect_duration:63,sipcallerip:3221225985,sipcalledip:null,callId:'private'}
  assert.deepEqual(webCdrResult(base),{ID:base.ID,sipcallerip:'192.0.2.1',sipcalledip:null,duration:'01:00:01',
    connect_duration:'01:03',_duration:'3601',_connect_duration:'63'})
  assert.equal(webCdrResult({...base,connect_duration:null}).connect_duration,null)
})

function compileQuality(input:Record<string,unknown>) {
  const request=webCdrRequest.parse({...listing,fdateto:'2026-01-03T00:00:00',...input})
  if(request.module!=='CDR') throw Error()
  const {sql,parameters}=webCdrSelection(db,request).total.compile()
  return {sql:sql.replaceAll('`',''),params:parameters.slice(1)}
}

test('LISTING requires a date bound and applies inclusive duration, MOS and RTCP thresholds',()=>{
  assert.equal(webCdrRequest.safeParse(listing).success,false)
  const {sql,params}=compileQuality({fdurationgt:'10',fdurationlt:11,fmosadapt:4.4,frtcp_avgjitter:2.5,
    frtcp_maxfr:0.4,frtcp_avgfr:0.1})
  assert.match(sql,/duration >= \? and c.duration < \?/)
  assert.match(sql,/a_mos_adapt_mult10 <= \? or c.b_mos_adapt_mult10 <= \?/)
  assert.match(sql,/a_rtcp_avgjitter_mult10 >= \? or c.b_rtcp_avgjitter_mult10 >= \?/)
  assert.deepEqual(params,[10,11,44,44,25,25,1,1,3,3])
})

test('normal PDV and loss use cumulative counts per leg, strict uses exact buckets with AND',()=>{
  const normal=compileQuality({floss9:2,floss10:3,f_d200:1,f_d300:5,f_d_strict:'false'})
  assert.match(normal.sql,/a_sl1 \+ c.a_sl2 .*a_sl9\) >= \? or \(c.b_sl1/)
  assert.match(normal.sql,/b_sl9\) >= \?\) or \(\(c.a_sl1 .*a_sl10\) >= \?/)
  assert.match(normal.sql,/b_sl10\) >= \?\)\) and .*a_d200 \+ c.a_d300/)
  const exact=compileQuality({floss9:2,floss10:3,f_d200:1,f_d300:5,floss_strict:'true',f_d_strict:1})
  assert.doesNotMatch(exact.sql,/\+/)
  assert.match(exact.sql,/b_sl9\) >= \?\) and \(\(c.a_sl10/)
  assert.match(exact.sql,/b_d200\) >= \?\) and \(\(c.a_d300/)
  assert.deepEqual(exact.params,[2,2,3,3,1,1,5,5])
  for(const flag of ['yes','0 or 1',2,null,{}])
    assert.throws(()=>compileQuality({floss_strict:flag}))
})

test('LISTING results expose both RTP directions, scaled MOS and RTCP values and missing data',()=>{
  const values=webCdrResult({duration:5,connect_duration:4,sipcallerip:null,sipcalledip:null,
    a_sl1:2,b_d70:1,a_mos_f1_mult10:45,b_mos_min_mult10:null,a_rtcp_avgjitter_mult10:17,
    b_rtcp_maxjitter:4,a_rtcp_avgfr_mult10:2,b_rtcp_maxfr:1,a_rtcp_maxfr:null})
  assert.equal(values.a_sl1,'2')
  assert.equal(values.b_d70,'1')
  assert.equal(values.a_mos_f1,'4.5')
  assert.equal(values.b_mos_min,null)
  assert.equal(values.a_rtcp_avgjitter,1.7)
  assert.equal(values.b_rtcp_maxjitter,4)
  assert.equal(values.a_rtcp_avgfr,0.1)
  assert.equal(values.b_rtcp_maxfr,0.4)
  assert.equal(values.a_rtcp_maxfr,null)
})

test('LISTING selects RTP summary and stream fields only for the result page',()=>{
  const p=webCdrRequest.parse({...listing,fdateto:'2026-01-03T00:00:00'})
  if(p.module!=='CDR') throw Error()
  const {rows,total}=webCdrSelection(db,p)
  const sql=rows.compile().sql.replaceAll('`','')
  for(const field of ['a_saddr','b_saddr','a_index','b_index','a_avgjitter_mult10','b_maxjitter','lost',
    'delay_sum','delay_cnt','a_delay_cnt','b_delay_sum','packet_loss_perc_mult1000','mos_min_mult10',
    'rtcp_avgjitter_mult10','rtcp_avgfr_mult10']) {
    assert.ok(sql.includes('c.'+field+' as '+field),field)
    assert.ok(!total.compile().sql.includes(field))
  }
})

test('LISTING matches exact SIP status codes and prefix masks as numeric predicates',()=>{
  for(const fsipresponse of [487,'487','487%']) {
    const {sql,params}=compileQuality({fsipresponse})
    assert.match(sql,/c.lastSIPresponseNum = \?/)
    assert.doesNotMatch(sql,/cdr_sip_response|like/)
    assert.deepEqual(params,[487])
  }
  for(const fsipresponse of ['4%','4XX'])
    assert.deepEqual(compileQuality({fsipresponse}).params,[400,499])
  for(const fsipresponse of ['48%','48X'])
    assert.deepEqual(compileQuality({fsipresponse}).params,[480,489])
})

test('LISTING applies exclusions to the whole SIP response list and binds last-response text',()=>{
  const combined=compileQuality({fsipresponse:'4%, 500, !487'})
  assert.deepEqual(combined.params,[400,499,500,487])
  assert.match(combined.sql,/\(c.lastSIPresponseNum between \? and \? or c.lastSIPresponseNum = \?\) and not coalesce/)
  const negative=compileQuality({fsipresponse:'!404,!487'})
  assert.match(negative.sql,/not coalesce\(\(c.lastSIPresponseNum = \? or c.lastSIPresponseNum = \?\), 0\)/)
  const text=compileQuality({fsipresponse:"200 OK,487,!200 O%_'"})
  assert.deepEqual(text.params,['200 OK',487,"200 O%=_'"])
  assert.match(text.sql,/exists \(select 1 from cdr_sip_response as sr\s+where sr.id = c.lastSIPresponse_id/)
  assert.doesNotMatch(text.sql,/cdr_siphistory|200 OK|200 O%/)
  assert.deepEqual(compileQuality({fsipresponse:'%OK%'}).params,['%OK%'])
})

test('LISTING rejects malformed and excessive last SIP response selectors',()=>{
  for(const fsipresponse of [99,700,400.5,'4xx','4X7','4X','4XXX','800%','404-487','200,','!!200',
    '4%,,5%','R(.*)','200 OK\nMore','404,'.repeat(12)+'487','200 '+'x'.repeat(252),[200],false,null])
    assert.throws(()=>compileQuality({fsipresponse}),String(fsipresponse))
})

test('LISTING evaluates the stream count and packet extrema over the complete CDR',()=>{
  const filters={frtp_port:16384,frtp_streams_ge:'3',frtp_stream_packets_ge:500,frtp_stream_packets_le:'10'}
  const {sql,params}=compileQuality(filters)
  assert.deepEqual(params,[16384,3,500,10])
  assert.match(sql,/r.sport = \?\) and exists \(select r.cdr_ID from cdr_rtp as r where r.cdr_ID = c.ID and r.calldate = c.calldate group by r.cdr_ID, r.calldate having count\(\*\) >= \? and max\(r.received\) >= \? and min\(r.received\) <= \?\)/)
  assert.doesNotMatch(sql,/join cdr_rtp|a_index|b_index/)
  const p=webCdrRequest.parse({...listing,fdateto:'2026-01-03T00:00:00',...filters})
  if(p.module!=='CDR') throw Error()
  const rows=webCdrSelection(db,p).rows.compile()
  assert.equal(rows.sql.replaceAll('\x60','').split(' where ').slice(1).join(' where ').split(' order by ')[0],
    sql.split(' where ').slice(1).join(' where '))
})

test('LISTING validates stream and packet thresholds independently, including GUI upper bounds',()=>{
  for(const [key,limit] of [['frtp_streams_ge',99],['frtp_stream_packets_ge',99999],['frtp_stream_packets_le',99999]] as const) {
    for(const n of [1,limit])assert.deepEqual(compileQuality({[key]:String(n)}).params,[n])
    for(const invalid of [0,-1,limit+1,1.5,true,'1 or 1',null])assert.throws(()=>compileQuality({[key]:invalid}))
  }
  assert.doesNotMatch(compileQuality({frtp_port:9000}).sql,/group by|having/)
  assert.doesNotMatch(compileQuality({frtp_stream_packets_ge:100}).sql,/min\(|r.sport/)
  assert.doesNotMatch(compileQuality({frtp_stream_packets_le:10}).sql,/max\(|r.sport/)
})

test('LISTING uses the RTP source port of any recorded stream without multiplying CDR rows',()=>{
  const request=webCdrRequest.parse({...listing,fdateto:'2026-03-01T00:00:00',frtp_port:'16384'})
  if(request.module!=='CDR') throw Error()
  const {rows,total}=webCdrSelection(db,request)
  for(const query of [rows.compile(),total.compile()]) {
    const text=query.sql.replaceAll('\x60','')
    assert.match(text,/exists \(select r.cdr_ID from cdr_rtp as r where r.cdr_ID = c.ID and r.calldate = c.calldate and r.sport = \?\)/)
    assert.doesNotMatch(text,/join cdr_rtp|r\.dport/)
    assert.equal(query.parameters[1],16384)
  }
  assert.doesNotMatch(compileQuality({}).sql,/cdr_rtp/)
  for(const port of [1,65535])assert.deepEqual(compileQuality({frtp_port:port}).params,[port])
  for(const frtp_port of [0,-1,65536,1.5,'10000-20000','5060 or 1',true,null])
    assert.throws(()=>compileQuality({frtp_port}))
})

test('LISTING separates the RTCP jitter, fraction lost and MOS side switches',()=>{
  const {sql,params}=compileQuality({fmos_callerd_type:'1',fmosf2_called:'4.4',
    frtcp_jitter_callerd_type:1,frtcp_maxjitter:10,frtcp_maxjitter_called:12,frtcp_avgjitter_called:3.5,
    frtcp_avgfr:0.1,frtcp_avgfr_called:0.6})
  assert.deepEqual(params,[44,10,12,35,3,3])
  assert.match(sql,/b_mos_f2_mult10 <= \?.*a_rtcp_maxjitter >= \? and c.b_rtcp_maxjitter >= \?.*b_rtcp_avgjitter_mult10 >= \?/)
  assert.doesNotMatch(sql,/a_mos_f2|a_rtcp_avgjitter/)
  assert.match(sql,/a_rtcp_avgfr_mult10 >= \? or c.b_rtcp_avgfr_mult10 >= \?/)
  const b=compileQuality({frtcp_fr_callerd_type:1,frtcp_maxfr_called:0.4,frtcp_avgfr_called:'0.3'})
  assert.deepEqual(b.params,[1,8])
  assert.doesNotMatch(b.sql,/a_rtcp/)
  assert.throws(()=>compileQuality({frtcp_fr_callerd_type:'yes'}))
  assert.throws(()=>compileQuality({fmosf2_called:-1}))
})

test('only separate single MOS and RTCP thresholds ignore zero, unlike intervals',()=>{
  const empty=compileQuality({})
  assert.deepEqual(compileQuality({fmos_callerd_type:1,fmosf1:0,fmosadapt_called:'0',
    frtcp_fr_callerd_type:1,frtcp_avgfr_called:0,frtcp_jitter_callerd_type:1,frtcp_maxjitter:0}),empty)
  assert.deepEqual(compileQuality({frtcp_maxjitter:0}).params,[0,0])
  assert.deepEqual(compileQuality({fmos_min_callerd_type:1,fmos_min_ge_called:'0'}).params,[0,10])
})

test('RTP intervals keep both bounds on the same side and allow independent ranges',()=>{
  const any=compileQuality({fjitter_max_ge:2,fjitter_max_lt:'5',fjitter_max_lt_called:3})
  assert.match(any.sql,/\(\(c.a_maxjitter >= \? \* \? and c.a_maxjitter < \? \* \?\) or \(c.b_maxjitter >= \? \* \? and c.b_maxjitter < \? \* \?\)\)/)
  assert.deepEqual(any.params,[2,1,5,1,2,1,5,1])
  const separate=compileQuality({fjitter_max_callerd_type:'1',fjitter_max_ge:2,fjitter_max_lt:5,
    fjitter_max_ge_called:1,fjitter_max_lt_called:'3'})
  assert.doesNotMatch(separate.sql,/ or /)
  assert.deepEqual(separate.params,[2,1,5,1,1,1,3,1])
  assert.deepEqual(compileQuality({fjitter_max_ge_called:2}),compileQuality({}))
})

test('RTP interval fields use fixed sensor columns and bind fractional limits and zero',()=>{
  for(const [name,column,scale] of [
    ['fdelay_avg','delay_avg_mult100',100],['fdelay_sum','delay_sum',1],['fjitter_avg','avgjitter_mult10',10],
    ['fpacket_loss_perc','packet_loss_perc_mult1000',1000],['fmos_min','mos_min_mult10',10],
    ['fmos_f1_avg','mos_f1_mult10',10],['fmos_f2_avg','mos_f2_mult10',10],['fmos_adapt_avg','mos_adapt_mult10',10],
  ] as const){
    const {sql,params}=compileQuality({[name+'_callerd_type']:1,[name+'_ge_called']:0,[name+'_lt_called']:'0.29'})
    assert.ok(sql.includes('c.b_'+column+' >= ? * ? and c.b_'+column+' < ? * ?'))
    assert.deepEqual(params,[0,scale,0.29,scale])
  }
  for(const bad of [{fjitter_max_callerd_type:2},{fmos_min_lt:-1},{fdelay_sum_ge:'0 or 1'},
    {fpacket_loss_perc_ge_called:true},{fdelay_avg_gt:1},{quality:{fjitter_max_lt:2}}])
    assert.throws(()=>compileQuality(bad))
})

test('LISTING filters caller name, RTP source and UA, each with its own side selector',()=>{
  const {params,sql}=compileQuality({fcallername:'Test_2%',fa_ua:'PBX%',fa_saddr:'192.0.2.1'})
  assert.deepEqual(params,[3221225985,3221225985,'PBX%','PBX%','Test!_2%'])
  assert.match(sql,/\(c.a_saddr = \? or c.b_saddr = \?\) and \(c.a_ua_id in \(select u.id from cdr_ua as u where u.ua like \? escape '!'\) or c.b_ua_id in \(select .* and c.callername like \?/)
  const mixed=compileQuality({fab_ua_type:1,fb_ua:'phone',fa_saddr:'192.0.2.2'})
  assert.match(mixed.sql,/c.a_saddr = \? or c.b_saddr = \?.*c.b_ua_id in \(select .*u.ua = \?/)
  assert.doesNotMatch(mixed.sql,/c.a_ua_id/)
  assert.deepEqual(compileQuality({fb_ua:'phone',fb_saddr:'192.0.2.2'}),compileQuality({}))
  assert.deepEqual(compileQuality({fab_saddr_type:'1',fb_saddr:'192.0.2.1',fa_ua:'a',fb_ua:'b',fab_ua_type:'1'}).params,[3221225985,'a','b'])
  for(const extra of [{fa_saddr:'127.0.0.256'},{fab_saddr_type:2},{fab_ua_type:-1},{fcallername:42},{fa_ua:[]}])
    assert.throws(()=>compileQuality(extra))
})

test('LISTING matches RTP state by the two recorded stream indices including index zero',()=>{
  const counts={missing:[0],zero_one:[0,1],exists:[1,2],one_way:[1],two_way:[2]}
  for(const [frtp_state,want] of Object.entries(counts)) {
    const {sql,params}=compileQuality({frtp_state})
    assert.match(sql,/c.a_index is not null.*c.b_index is not null.* in \(/)
    assert.deepEqual(params,want)
  }
  assert.deepEqual(compileQuality({fone_way:1}),compileQuality({frtp_state:'one_way'}))
  assert.deepEqual(compileQuality({fmissing_rtp:'true'}),compileQuality({frtp_state:'missing'}))
  assert.deepEqual(compileQuality({fmissing_rtp:0,fone_way:false}),compileQuality({}))
  assert.throws(()=>compileQuality({frtp_state:'unknown'}))
  assert.throws(()=>compileQuality({fone_way:'yes'}))
})

test('LISTING includes and excludes by the call payload, not the other stream codec',()=>{
  const {sql,params}=compileQuality({fcodec:'3,18',fexclude_codec:8})
  assert.match(sql,/c.payload in \(\?, \?\) and c.payload not in \(\?\)/)
  assert.doesNotMatch(sql,/a_payload|b_payload|is null/)
  assert.deepEqual(params,[3,18,8])
  assert.deepEqual(compileQuality({fexclude_codec:'0,8'}).params,[0,8])
  for(const fexclude_codec of ['0,',-1,'2 or 3','8,'.repeat(32)+'3'])
    assert.throws(()=>compileQuality({fexclude_codec}))
})

test('LISTING filters hangup side, missing BYE and the GUI termination code list',()=>{
  const caller=compileQuality({fwho_hangup:'1',fbye:'true'})
  assert.match(caller.sql,/c.whohanged = \? and c.bye = \?/)
  assert.deepEqual(caller.params,['caller',1])
  const called=compileQuality({fwho_hangup:2,fbye_code:'2,104',fbye:false})
  assert.match(called.sql,/c.whohanged = \? and c.bye in \(\?, \?\)/)
  assert.deepEqual(called.params,['callee',2,104])
  assert.deepEqual(compileQuality({fbye_code:110}).params,[110])
  assert.deepEqual(compileQuality({fbye:'false'}),compileQuality({}))
  for(const extra of [{fwho_hangup:0},{fwho_hangup:3},{fbye_code:'1'},{fbye_code:'2,111'},
    {fbye_code:'104 or 1'},{fbye_code:'2,'},{fbye:'yes'}])assert.throws(()=>compileQuality(extra))
})

test('LISTING time filters include the lower bound and exclude the upper even at zero',()=>{
  const {sql,params}=compileQuality({fconnect_durationgt:0,fconnect_durationlt:'114',
    fpddgt:'0',fpddlt:1,fringinggt:'0.5',fringinglt:2})
  assert.match(sql,/c.connect_duration >= \? and c.connect_duration < \?/)
  assert.match(sql,/c.progress_time >= \? and c.progress_time < \?/)
  assert.match(sql,/cast\(c.duration as decimal\(20,6\)\) - c.connect_duration - c.progress_time\) >= \?/)
  assert.match(sql,/c.connect_duration - c.progress_time\) < \?/)
  assert.deepEqual(params,[0,114,0,1,0.5,2])
  assert.doesNotMatch(compileQuality({}).sql,/cast\(c.duration/)
  for(const prefix of ['fconnect_duration','fpdd','fringing']) {
    assert.deepEqual(compileQuality({[prefix+'lt']:0}).params,[0])
    for(const bad of ['1s',-1,null,true,'1 OR 1'])
      assert.throws(()=>compileQuality({[prefix+'gt']:bad}))
  }
})

test('LISTING number search modes respect side choice and leave domains independent',()=>{
  for(const [mode,like] of [[0,'10_!'],['1','10!_!!%'],[2,'%10!_!!'],[3,'%10!_!!%']] as const){
    const {params}=compileQuality({fcallerd_search_type:mode,fcaller:'10_!',fcaller_domain:'domain'})
    assert.deepEqual(params,[like,like,'domain','domain'])
  }
  assert.deepEqual(compileQuality({fcallerd_search_type:2,fcallerd_type:1,fcalled:'001'}).params,['%001'])
  assert.deepEqual(compileQuality({fcallerd_search_type:'1',fcallerd_type:1,fcaller:'01',fcalled:'02'}).params,['01%','02%'])
  assert.deepEqual(compileQuality({fcallerd_search_type:0,fcaller:'%01'}).params,['%01','%01'])
})

test('LISTING numbers reuse bounded CDR regular expressions with bound parameters',()=>{
  const pattern='^12[0-9]{2}$'
  const {params,sql}=compileQuality({fcallerd_search_type:'4',fcaller:pattern})
  assert.deepEqual(params,['(?i)'+pattern,'(?i)'+pattern])
  assert.match(sql,/c\.caller as char\) regexp \?.* or .*c\.called as char\) regexp \?/)
  assert.ok(!sql.includes(pattern))
  for(const fcalled of ['(1+)+','[','1'.repeat(81),'1|2'])
    assert.throws(()=>compileQuality({fcallerd_search_type:4,fcallerd_type:1,fcalled}))
  for(const mode of [5,-1,'1.0',false,null])
    assert.throws(()=>compileQuality({fcallerd_search_type:mode}))
})

const timing={duration:30,connect_duration:24,sipcallerip:null,sipcalledip:null}
test('LISTING preserves raw sensor counters and scales the aggregate and per-leg RTP metrics',()=>{
  const row=webCdrResult({...timing,jitter_mult10:20,mos_min_mult10:42,packet_loss_perc_mult1000:72,
    delay_avg_mult100:7568,delay_sum:1665,delay_cnt:22,lost:4,rtcp_avgfr_mult10:6425,rtcp_avgjitter_mult10:645,
    a_avgjitter_mult10:'10',b_avgjitter_mult10:20,a_maxjitter:9,b_maxjitter:12,
    a_packet_loss_perc_mult1000:0,b_packet_loss_perc_mult1000:15,a_delay_avg_mult100:0,b_delay_avg_mult100:9750,
    a_rtcp_avgfr_mult10:1285,b_rtcp_avgfr_mult10:null,a_mos_min_mult10:42})
  assert.deepEqual([row.lost,row.delay_sum,row.delay_cnt,row.packet_loss_perc_mult1000],['4','1665','22','72'])
  assert.deepEqual([row.jitter,row.mos_min,row.packet_loss_perc,row.delay_avg],[2,4.2,0.072,75.68])
  assert.deepEqual([row.rtcp_avgfr,row.rtcp_avgjitter,row.a_rtcp_avgfr,row.b_rtcp_avgfr],[642.5,64.5,50.2,null])
  assert.deepEqual([row.a_avgjitter,row.b_avgjitter,row.a_maxjitter,row.b_maxjitter],[1,2,'9','12'])
  assert.deepEqual([row.a_packet_loss_perc,row.b_packet_loss_perc,row.a_delay_avg,row.b_delay_avg],[0,0.015,0,97.5])
  assert.equal(row.a_mos_min,'4.2')
})

test('LISTING formats RTP addresses and codec labels and leaves missing measurements null',()=>{
  const row=webCdrResult({...timing,a_index:0,b_index:2,a_saddr:3221225985,b_saddr:'3325256706',a_payload:8,b_payload:0})
  assert.deepEqual([row.a_index,row.b_index,row.a_saddr,row.b_saddr],['0','2','192.0.2.1','198.51.100.2'])
  assert.deepEqual([row.a_payload,row.b_payload,row.a_codec,row.b_codec],['8','0','G.711a','G.711u'])
  const more=webCdrResult({...timing,a_payload:'3',b_payload:18})
  assert.deepEqual([more.a_codec,more.b_codec],['GSM','G729'])
  const empty=webCdrResult({...timing,a_payload:null,b_saddr:null,jitter_mult10:null,mos_min_mult10:null,
    b_delay_avg_mult100:null,a_packet_loss_perc_mult1000:null})
  for(const field of ['a_codec','b_saddr','jitter','mos_min','b_delay_avg','a_packet_loss_perc'])
    assert.equal(empty[field],null)
})

test('LISTING returns SIP termination data, original timestamp and exact CDR reference as strings',()=>{
  const row=webCdrResult({...timing,calldate:'2026-03-20 21:38:05',cdr_ID:'9007199254740993',
    lastSIPresponse:'200 OK',lastSIPresponse_id:12,a_ua_id:35,b_ua_id:null,whohanged:'callee',bye:3,sighup:0})
  assert.equal(row._sql_calldate,'2026-03-20 21:38:05')
  assert.equal(row.cdr_ID,'9007199254740993')
  assert.equal(row.sipresponse,'200 OK')
  assert.equal(row.sipresponse,row.lastSIPresponse)
  assert.deepEqual([row.lastSIPresponse_id,row.a_ua_id,row.b_ua_id],['12','35',null])
  assert.deepEqual([row.whohanged,row.bye,row.sighup],['callee','3','0'])
  const missing=webCdrResult({...timing,cdr_ID:null,lastSIPresponse:null,whohanged:null,bye:0})
  assert.deepEqual([missing.cdr_ID,missing.sipresponse,missing.whohanged,missing.bye],[null,null,null,'0'])
})

test('LISTING ringing_time excludes PDD for answered and cancelled calls and preserves missing times',()=>{
  const answered=webCdrResult({...timing,duration:66,connect_duration:65,progress_time:1})
  assert.equal(answered.ringing_time,0)
  assert.equal(answered._duration,'66')
  const cancelled=webCdrResult({...timing,duration:19,connect_duration:0,progress_time:17,lastSIPresponseNum:487})
  assert.equal(cancelled.ringing_time,2)
  assert.equal(webCdrResult({...timing,progress_time:'0'}).ringing_time,6)
  for(const key of ['duration','connect_duration','progress_time'])
    assert.equal(webCdrResult({...timing,progress_time:1,[key]:null}).ringing_time,null)
})

test('LISTING allows PDD ordering and keeps termination fields out of the count query',()=>{
  const request={...listing,fdateto:'2026-12-20T00:00:00'}
  for(const direction of ['ASC','DESC']) {
    const p=webCdrRequest.parse({...request,sort:[{property:'progress_time',direction}]})
    if(p.module!=='CDR') throw Error()
    const {rows,total}=webCdrSelection(db,p)
    const sql=rows.compile().sql.replaceAll('`','')
    assert.ok(sql.includes('order by c.progress_time '+direction.toLowerCase()+', c.ID desc'))
    for(const field of ['c.whohanged','c.bye','c.sighup','c.lastSIPresponse_id','c.a_ua_id','c.b_ua_id','n.cdr_ID'])
      assert.ok(sql.split(' from ')[0]!.includes(field))
    assert.doesNotMatch(total.compile().sql,/whohanged|sighup|order by|cdr_ua|cdr_sip_response/)
  }
  assert.ok(!webCdrRequest.safeParse({...request,sort:[{property:'progress_time desc',direction:'ASC'}]}).success)
})

test('LISTING defaults to Caller or Called for each pair and ignores the disabled input',()=>{
  const filters={fcaller:'10%',fcalled:'20',fcaller_domain:'test.example',fcalled_domain:'other.example',
    fsipcallerip:'192.0.2.1',fsipcalledip:'192.0.2.2'}
  const {sql,params}=compileQuality(filters)
  assert.deepEqual(params,['10%','10%','test.example','test.example',3221225985,3221225985])
  assert.match(sql,/calldate <= \? and \(c.caller like .* or c.called like .*\) and \(c.caller_domain = \? or c.called_domain = \?\) and \(c.sipcallerip = \? or c.sipcalledip = \?\)/)
  assert.deepEqual(compileQuality({...filters,fcallerd_type:0,fcallerd_domain_type:'0',fsipcallerdip_type:0}),{sql,params})
  assert.deepEqual(compileQuality({fcalled:'20',fcalled_domain:'other.example',fsipcalledip:'192.0.2.2'}),compileQuality({}))
})

test('LISTING keeps directional number, domain and SIP IP filters independent',()=>{
  const {sql,params}=compileQuality({fcallerd_type:'1',fcaller:'10',fcalled:'20',fcaller_domain:'pbx.test',
    fsipcallerdip_type:1,fsipcalledip:'192.0.2.1'})
  assert.match(sql,/c.caller = \? and c.called = \? and \(c.caller_domain = \? or c.called_domain = \?\) and c.sipcalledip = \?/)
  assert.deepEqual(params,['10','20','pbx.test','pbx.test',3221225985])
  const b=compileQuality({fcallerd_type:1,fcalled:'20',fcallerd_domain_type:1,fcalled_domain:'pbx.test',
    fsipcallerdip_type:'1',fsipcallerip:'192.0.2.2',fsipcalledip:'192.0.2.1'})
  assert.deepEqual(b.params,['20','pbx.test',3221225986,3221225985])
  assert.doesNotMatch(b.sql,/ or /)
  for(const key of ['fcallerd_type','fcallerd_domain_type','fsipcallerdip_type'])
    for(const value of [2,-1,null,false,'AND','0 or 1'])
      assert.throws(()=>compileQuality({[key]:value}))
})

test('LISTING includes both time boundaries for rows and counts, even at the same second',()=>{
  const stamp='2026-03-01T10:00:00'
  const p=webCdrRequest.parse({...listing,fdatefrom:stamp,fdateto:stamp,fcaller:'201'})
  if(p.module!=='CDR') throw Error()
  const {rows,total}=webCdrSelection(db,p)
  for(const query of [rows.compile(),total.compile()]) {
    assert.match(query.sql.replaceAll('`',''),/c.calldate >= \? and c.calldate <= \? and \(c.caller = \? or c.called = \?\)/)
    assert.deepEqual(query.parameters.slice(0,4),['2026-03-01 10:00:00','2026-03-01 10:00:00','201','201'])
  }
})
