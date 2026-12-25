import { webFileBatch } from '../server/utils/web-file-batch.ts'
import { IncomingMessage,ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createError,createEvent } from 'h3'
import { webEndpoint } from '../server/utils/web-endpoint.ts'
import { webApiBody,webForm,webNumber } from '../server/utils/web-api.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { auditRoute } from '../server/utils/audit-policy.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { webAllowed,webRequest } from '../server/utils/web-api.ts'
import type {Identity} from '../shared/access.ts'
test('HTTP API 2 accepts curl -d JSON, explicit JSON and encoded fields without changing values',()=>{
  const mime='application/x-www-form-urlencoded'
  const params={startTime:'2026-03-01',callId:'a+b%2F&tag=17@pbx',caller:'+7%'}
  const credentials={user:'reader',password:'тест+%25&x=y'}
  const data={task:'getVoipCalls',...credentials,params}
  const body=' \r\n'+JSON.stringify(data)+'\n'
  const form=new URLSearchParams({...data,params:JSON.stringify(params)}).toString()
  for (const parsed of [webApiBody(body,mime),webApiBody(body,'application/json'),webApiBody(form,mime)]) {
    assert.deepEqual(parsed,data)
    assert.deepEqual(webRequest.parse(parsed),webRequest.parse(data))
  }
  assert.equal(webApiBody(form,'application/json'),null)
  assert.equal(webApiBody(form+'&user=another',mime),null)
  assert.equal(webApiBody(body+'&'+form,mime),null)
  assert.equal(webApiBody('{"task":',mime),null)
  assert.ok(!webRequest.safeParse(webForm(body)).success)
})

test('curl JSON still requires a valid HTTP API 2 request and local credentials',()=>{
  const mime='application/x-www-form-urlencoded'
  const data={task:'getVoipCalls',user:'reader',password:'fake',params:{startTime:'2026-03-01'}}
  for(const extra of [{user:''},{password:undefined},{params:{}},{task:'unknown'},{admin:true}])
    assert.equal(webRequest.safeParse(webApiBody(JSON.stringify({...data,...extra}),mime)).success,false)
})

test('external API strictly validates selectors, flags, dates and paging',()=>{
  const base={user:'reader',password:'fake',task:'getVoipCalls'}
  const params={startTime:'2026-03-01',onlyConnected:'0',cdrId:'18446744073709551615'}
  const data=webRequest.parse({...base,params})
  assert.ok(data.task==='getVoipCalls'&&!data.params.onlyConnected&&data.params.startTime==='2026-03-01 00:00:00')
  for(const extra of [{size:501},{startTime:'2026-02-31'},{startTimeTo:'2025-01-01'},{cdrId:9007199254740992},{onlyConnected:'no'}])
    assert.ok(!webRequest.safeParse({...base,params:{...params,...extra}}).success)
  // Numbers arrive as JSON numbers or as form text. Nothing else stands for one.
  for(const extra of [{size:'25',offset:10},{size:25,offset:'0'}])
    assert.ok(webRequest.safeParse({...base,params:{...params,...extra}}).success)
  for(const value of [null,'',[],true,' 5','5.0','-1',1.5])
    for(const key of ['size','offset']) assert.ok(!webRequest.safeParse({...base,params:{...params,[key]:value}}).success)
  for(const sensorId of [null,'',[],true])
    assert.ok(!webRequest.safeParse({...base,task:'listActiveCalls',params:{sensorId}}).success)
  assert.ok(webRequest.safeParse({...base,task:'listActiveCalls',params:{sensorId:'0'}}).success)
  for (const params of [{cdrId:[1,'2']},{callId:'call',cidMerge:true},{cdrId:1,zip:true}])
    assert.ok(webRequest.safeParse({...base,task:'getPCAP',params}).success)
  for(const selector of [{},{cdrId:1,callId:'a'},{cdrId:[1,'1']},{cdrId:[]},{cdrId:[1,2,3,4,5,6,7,8,9,10,11]}])
    assert.ok(!webRequest.safeParse({...base,task:'getPCAP',params:selector}).success)
})
test('recording format, answer filter and date hint are strict and confined to getVoiceRecording',()=>{
  const base={user:'reader',password:'fake',task:'getVoiceRecording'}
  const params={callId:'leg@pbx',ogg:true,saveaudio_afterconnect:'yes',calldate:'2024-02-29'}
  assert.deepEqual(webRequest.parse({...base,params}).params,params)
  assert.ok(webRequest.safeParse({...base,params:{cdrId:[12,13],ogg:1,zip:true,saveaudio_afterconnect:'no',calldate:'2024-02-29 12:45:00'}}).success)
  assert.ok(!webRequest.safeParse({...base,task:'getPCAP',params}).success)
  for(const extra of [{calldate:'2023-02-29'},{calldate:'2024-02-29 24:00:00'},{ogg:'yes'},{saveaudio_afterconnect:true},{cdrId:12}])
    assert.ok(!webRequest.safeParse({...base,params:{...params,...extra}}).success)
})
test('Call-ID intervals are positive seconds and limited to the documented selectors',()=>{
  for (const task of ['getShareURL','getPCAP']) {
    const parse=(params:object)=>webRequest.safeParse({task,user:'reader',password:'fake',params})
    assert.ok(parse({callId:'a',cidInterval:'60'}).success)
    for (const value of [0,-5,1.3,1e15,'1m',true,null]) assert.ok(!parse({callId:'a',cidInterval:value}).success)
    assert.ok(!parse({cdrId:1,cidInterval:10}).success)
  }
  assert.deepEqual(webNumber('10_!%'),['like','10!_!!%'])
  assert.deepEqual(webNumber('10_'),['=','10_'])
  assert.deepEqual(webForm('task=listCdrIds&params=%7B%22size%22%3A2%7D'),{task:'listCdrIds',params:{size:2}})
  assert.equal(webForm('user=a&user=b'),null)
  assert.equal(webForm('params=invalid'),null)
})
test('getVoipCalls accepts a bounded list of distinct custom header names',()=>{
  const base={user:'reader',password:'fake',task:'getVoipCalls'}
  const parse=(customHeaders:unknown)=>webRequest.safeParse({...base,params:{startTime:'2026-03-01',customHeaders}})
  const result=parse('X-VoipMonitor-Custom1, x-Team#1')
  assert.ok(result.success && result.data.task==='getVoipCalls')
  assert.deepEqual(result.data.params.customHeaders,['X-VoipMonitor-Custom1','x-Team#1'])
  for (const value of ['',[],['X-Team'],'X-Team,','X-Team,x-team','X-Team#11','Call-ID','X-PIN','X-Token','X-Auth',
    'X-Team\u0060 as col',Array.from({length:28},(_,i)=>'X-A'+i).join(',')])
    assert.equal(parse(value).success,false)
})
test('getShareURL accepts exactly one CDR key and preserves the SIP Call-ID verbatim',()=>{
  const base={user:'reader',password:'fake',task:'getShareURL'}
  const callId='AbC+/tag@pbx'
  const result=webRequest.parse({...base,params:{callId,rtp:1,sip_history:'1',validDays:15}})
  assert.deepEqual(result.params,{callId,rtp:true,sip_history:true,anonIps:true,validDays:15})
  assert.ok(webRequest.safeParse({...base,params:{cdrId:12}}).success)
  for(const params of [{},{callId:''},{callId,cdrId:12},{cdrId:[12]},{callId,cidMerge:true},{callId,validDays:0}])
    assert.ok(!webRequest.safeParse({...base,params}).success)
})
test('getAudioGraph requires one CDR, explicit graph and channel, and separate media permissions',()=>{
  const task='getAudioGraph'
  const parse=(params:object)=>webRequest.safeParse({user:'reader',password:'fake',task,params})
  const base={cdrId:'18446744073709551615',type:'ALL',side:'L'}
  assert.ok(parse(base).success)
  for(const extra of [{type:undefined},{side:undefined},{type:'WAV'},{side:'A'},{callId:'example'},{cdrId:[3]},{zip:true}])
    assert.equal(parse({...base,...extra}).success,false)
  const actor:Identity={id:'viewer',name:'user',provider:'voipmonitor',nativeActions:{fax:true} as Identity['nativeActions'],pending:false,grants:['calls','details','spectrogram']}
  assert.ok(!webAllowed(actor,task,'S'))
  assert.ok(!webAllowed(actor,task,'P')&&!webAllowed(actor,task,'ALL')&&!webAllowed(actor,'getVoiceRecording'))
  assert.ok(!webAllowed({...actor,restricted:true},task,'S'))
  for (const type of ['S','P','ALL'] as const)
    assert.ok(webAllowed({...actor,grants:['webApi','calls','details','play']},task,type))
})
test('CDR fax download uses the GUI fax permission, rejects masking and audits the CDR ID',()=>{
  const path='/api/calls/17/fax'
  const actor={id:'gui:1',name:'test',provider:'voipmonitor',grants:['calls','details'],nativeActions:{fax:true}} as Identity
  assert.deepEqual(apiRights(path,'GET',{},false,false,actor),['calls','details'])
  assert.equal(apiRights(path,'GET',{},true),null)
  assert.equal(apiRights(path,'GET',{},false,true),null)
  assert.equal(apiRights(path,'POST',{}),null)
  assert.deepEqual(auditRoute(path,'GET',{},false),{object:'calls',action:'fax',target:'17'})
})
test('getFaxContent accepts dated selectors and ZIP with GUI fax access only',()=>{
  const task='getFaxContent'
  const parse=(params:object)=>webRequest.safeParse({task,user:'reader',password:'fake',params})
  assert.ok(parse({cdrId:[1,2],zip:true}).success && parse({callId:'a',calldate:'2026-02-28'}).success)
  for(const p of [{callId:'a',cidMerge:true},{cdrId:1,ogg:true},{callId:'a',cdrId:1}]) assert.ok(!parse(p).success)
  const actor:Identity={id:'viewer',name:'user',provider:'voipmonitor',nativeActions:{fax:true} as Identity['nativeActions'],pending:false,grants:['calls','details','pcap']}
  assert.ok(webAllowed(actor,task))
  assert.ok(!webAllowed({...actor,nativeActions:{...actor.nativeActions!,fax:false}},task))
})
test('external API requires GUI task rights, no restricted profiles',()=>{
  const user:Identity={id:'a',name:'user',provider:'voipmonitor',nativeActions:{fax:true} as Identity['nativeActions'],pending:false,grants:['calls','details','pcap']}
  assert.ok(webAllowed(user,'getPCAP'))
  // The card and pcap.php ask for the same rights. The API must not be a way around them.
  assert.ok(!webAllowed({...user,grants:['webApi','calls','pcap']},'getPCAP'))
  assert.ok(!webAllowed({...user,grants:['webApi','calls','wav']},'getVoiceRecording'))
  assert.ok(webAllowed({...user,grants:['webApi','calls','details','wav']},'getVoiceRecording'))
  assert.ok(!webAllowed(user,'getVoiceRecording'))
  assert.ok(!webAllowed({...user,restricted:true},'getPCAP'))
  assert.ok(!webAllowed({...user,scopes:[{sensors:'1',ips:'',numbers:'',proxy:false,combine:'all'}]},'getPCAP'))
  assert.ok(!webAllowed({...user,grants:['calls','pcap']},'getPCAP'))
})

test('HTTP API errors preserve authentication status and never reflect input or download headers',async()=>{
  for(const accept of ['*/*','application/json','text/html']) for(const status of [401,403,500]) {
    const req=new IncomingMessage(new Socket())
    req.headers.accept=accept
    req.url='/php/api.php?password=hidden'
    const res=new ServerResponse(req)
    res.setHeader('content-disposition','attachment')
    res.setHeader('content-length','24')
    const result=await webEndpoint(async()=>{
      if(status===500) throw new Error('hidden')
      throw createError({statusCode:status,statusMessage:'hidden'})
    })(createEvent(req,res))
    assert.equal(res.statusCode,status)
    assert.equal(result.statusCode,status)
    assert.equal(result.success,false)
    assert.equal(res.getHeader('content-disposition'),undefined)
    assert.equal(res.getHeader('content-length'),undefined)
    assert.match(String(res.getHeader('content-type')),/^application\/json/)
    assert.doesNotMatch(JSON.stringify(result),/hidden/)
    req.socket.destroy()
  }
})

test('batch files report missing members and streams, separately from deadlines and permission errors',async()=>{
  const batch=webFileBatch(Date.now()+60000)
  const data=async function*(){yield Buffer.from('ok')}
  assert.equal(await batch.collect('11',async()=>{throw createError({statusCode:404})}),undefined)
  assert.equal((await batch.collect('12',consume=>consume(data(),'SIP')))?.toString(),'ok')
  assert.deepEqual(batch.missing,['11:all','12:SIP'])
  assert.ok(batch.skipped())
  await assert.rejects(batch.collect('13',async()=>{throw createError({statusCode:403})}),{statusCode:403})
  await assert.rejects(webFileBatch(0).collect('13',consume=>consume(data())),{statusCode:504})
})

test('API rejects tasks without a GUI permission mapping',()=>{
  const login={user:'reader',password:'fake'}
  for(const task of ['getDashboardPanel','handleActiveCall']){
    assert.equal(webRequest.safeParse({...login,task,params:{}}).success,false)
  }
})
