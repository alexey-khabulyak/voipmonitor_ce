import { nativeUsername } from '../shared/access.ts'
import { webAllowed } from '../server/utils/web-api.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { createHash, randomBytes } from 'node:crypto'
import { canReadMessageFile, canVisit, canViewFax, canViewLiveMap, journalAccess } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { nativeJob } from '../server/utils/native-monitor.ts'
import { cdrColumnsFor } from '../app/utils/cdrColumns.ts'
import { nativeReportCreate, nativeReportRename, nativeReportRequest } from '../shared/nativeReports.ts'
import { nativeAttemptLimit } from '../server/utils/native-lockout.ts'
import { nativeGrantKeys, nativeUpdate } from '../shared/nativeAccess.ts'
import { nativeDirectory, renewNativePassword } from '../server/utils/native-access.ts'
import { nativeReportTables } from '../server/utils/native-reports.ts'
import { reportGrants, reportGrantChanges } from '../server/utils/native-report-access.ts'
import { reportAccessQuery, reportAccessChange, reportSettingsChange } from '../shared/nativeReports.ts'
import { nativeReportSettings, reportSettingsPatch } from '../server/utils/native-report-settings.ts'
import { identityStore } from '../server/utils/identities.ts'
import { externalSession, mayRenewPassword, nativeAuthorScopes, nativeOtpCode, nativeOtpKey, nativeOtpMatches, nativeOtpStored, nativeOtpText, nativeSession, passwordDays, readNativeAccount, readNativeProfile, type NativeAccount } from '../server/utils/native-auth.ts'

const password = randomBytes(24).toString('hex')
const ip = '192.0.2.11'
function fixture():NativeAccount {
  const policy = {
    blocked:null, password_expired:0, max_bad_login_attempt:null, password_expiration_days:null,
    relogin_after_inactivity:null, logout_after_inactivity:null, simple_cdr:0, show_only_connected_calls:0,
    no_rtp:0, hide_cdr_groups:0, enable_login_ip:'192.0.2.0/24', ip:null, number:null, domain:null,
    vlan:null, custom_headers_cdr:null, custom_headers_message:null, ip_with_proxy:0, ip_number_domain_or:0,
    is_admin:0, can_cdr:1, can_write_cdr_note:1, can_play_audio:1, can_register:1, can_activecalls:1,
    can_listen_active_call:1, can_pcap:1, can_show_fax:1, can_upload_pcap:1, anon_pcap_download:0,
  }
  return {
    user:{...policy,id:7, username:'example', number:'50%', req_2fa:0, hasOtp:0, is_ms_sign_default:null,
      is_shib_default:null, is_gsign_default:null, password:createHash('sha256').update(password).digest('hex')},
    groups:[{...policy,id:3,domain:'one.example\r\ntwo.example',can_write_cdr_note:0},
      {...policy,id:5,ip:'192.0.2.1',can_register:0,can_play_audio:null,anon_pcap_download:1}],
    bindings:[{groupId:null,sensor:12},{groupId:null,sensor:25},{groupId:5,sensor:12}],
  }
}


test('tracker and local link permissions are separate and do not bypass CDR restrictions',()=>{
  const data=fixture()
  Object.assign(data.user,{number:null,can_tracker:1,can_cdr_share_local_private:1})
  data.groups=[]
  data.bindings=[]
  const login=()=>nativeSession(data,ip,password)!.identity
  assert.ok(login().nativeActions?.privateShare)
  assert.equal(webAllowed(login(),'getShareURL'),false)
  assert.equal(login().grants.includes('share'),false)
  assert.equal(login().grants.includes('tickets'),false)
  data.tracker=true
  Object.assign(data.user,{can_cdr_share_local_private:0,can_cdr_share_local_public:1})
  assert.ok(login().grants.includes('tickets'))
  assert.ok(login().grants.includes('share'))
  assert.equal(webAllowed(login(),'getShareURL'),true)
  assert.equal(login().nativeActions?.privateShare,undefined)
  data.user.anon_pcap_download=1
  assert.equal(webAllowed(login(),'getShareURL'),false)
  assert.equal(login().grants.includes('share'),false)
  Object.assign(data.user,{number:'50%',can_cdr_share_local_private:1,anon_pcap_download:0})
  assert.equal(login().grants.includes('share'),false)
  assert.equal(login().grants.includes('tickets'),false)
  assert.equal(login().nativeActions?.privateShare,undefined)
})

test('external sessions require the same trusted identity and current GUI rights on every refresh',async()=>{
  const data=fixture()
  data.user.enable_login_ip=Array.from({length:24},(_,i)=>'192.0.2.'+(i+1)).join('\r\n')
  const sso={provider:'remote',subject:'example'} as const
  const store=identityStore(async()=>data,async()=>data)
  const login=()=>store.signInExternal('192.0.2.24',sso)
  const id=await login()
  assert.equal((await store.refresh(id,'192.0.2.24',sso))?.id,'gui:7')
  assert.equal(await store.refresh(id,'192.0.2.24',{...sso,subject:'other'}),null)
  assert.equal(store.identify(id),null)
  assert.equal(await store.refresh(await login(),'192.0.2.24'),null)
  assert.equal(await store.refresh(await login(),'192.0.2.24',{...sso,provider:'google'}),null)
  await assert.rejects(store.signInExternal('192.0.2.25',sso),{code:401})
  await assert.rejects(store.signInExternal(ip,undefined),{code:401})
  const active=await login()
  data.user.hasOtp='1'
  assert.equal(await store.refresh(active,'192.0.2.24',sso),null)
  await assert.rejects(login(),{code:401})
  data.user.hasOtp=0
  for (const key of ['req_2fa','blocked','is_shib_default']) {
    data.user[key]=1
    await assert.rejects(login(),{code:401})
    data.user[key]=0
  }
  data.user.enable_login_ip+='\ninvalid'
  await assert.rejects(login(),{code:401})
})

test('direct OIDC sessions expire with the ID token and keep enforcing the native profile',async t=>{
  const data=fixture()
  const now=Date.now()
  const user={provider:'google',subject:'reader@example.org',expires:now+60000} as const
  const store=identityStore(async()=>data,async()=>data)
  const login=()=>store.signInExternal(ip,user)
  const active=await login()
  assert.equal((await store.refresh(active,ip))?.id,'gui:7')
  assert.equal(await store.refresh(active,'192.0.2.12'),null)
  data.user.hasOtp=1
  assert.equal(await store.refresh(active,ip),null)
  await assert.rejects(login(),{code:401})
  data.user.hasOtp=0
  data.user.req_2fa=1
  await assert.rejects(login(),{code:401})
  data.user.req_2fa=0
  const next=await login()
  t.mock.method(Date,'now',()=>user.expires)
  assert.equal(await store.refresh(next,ip),null)
  await assert.rejects(login(),{code:401})
})

test('active calls list and map are independent on the effective native profile',async()=>{
  const data=fixture()
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.ok(actor().grants.includes('live'))
  assert.equal(canViewLiveMap(actor()),false)
  data.groups[1]!.can_activecalls_map=1
  assert.equal(canViewLiveMap(actor()),false)
  data.user.can_activecalls_map=1
  assert.ok(canViewLiveMap(actor()))
  data.user.id_group=5
  for(const flag of [0,null,'1',2]) {
    data.groups[1]!.can_activecalls_map=flag
    assert.equal(canViewLiveMap(actor()),false)
  }
  data.groups[1]!.can_activecalls_map=1
  data.groups[1]!.can_activecalls=0
  assert.ok(canViewLiveMap(actor()))
  assert.ok(canVisit(actor(),'/live'))
  assert.ok(!actor().grants.includes('live'))
  data.groups[1]!.can_activecalls=1
  assert.ok(canViewLiveMap(actor()))
  data.groups[1]!.domain='example.org'
  assert.ok(canViewLiveMap(actor()))
  data.groups[1]!.domain=null
  const store=identityStore(async()=>data)
  const session=await store.login(ip,'example',password)
  let revoked=false
  store.watch(()=>{revoked=true})
  data.groups[1]!.can_activecalls_map=0
  assert.ok(!await store.refresh(session,ip))
  assert.ok(revoked)
})

test('native codebooks are separate from local directories, with effective read and write policies',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,can_edit_codebooks:0})
  const actor=()=>nativeSession(data,ip,password)!.identity
  const allowed=(kind:string,method='GET')=>apiRights('/api/native-codebooks',method,{kind},false,false,actor())
  assert.equal(canVisit(actor(),'/directories'),false)
  data.codebooks=['ip','ua']
  assert.ok(canVisit(actor(),'/directories'))
  assert.deepEqual(allowed('ip'),[])
  assert.equal(allowed('domain'),null)
  assert.equal(allowed('ip','PUT'),null)
  data.groups=[{...data.user,id:3,can_edit_codebooks:1}]
  assert.equal(allowed('ip','PUT'),null)
  data.user.id_group=3
  assert.deepEqual(allowed('ip','PUT'),[])
  assert.equal(allowed('ua','DELETE'),null)
  assert.equal(allowed('ip','POST'),null)
  assert.ok(!actor().grants.includes('directories') && !actor().grants.includes('directoryEdit'))
  assert.equal(canVisit(actor(),'/prefixes'),false)
  assert.equal(apiRights('/api/native-codebooks','GET',{kind:'ip'},false,true,actor()),null)
  data.bindings=[{groupId:3,sensor:1}]
  assert.equal(canVisit(actor(),'/directories'),false)
  assert.equal(allowed('ua'),null)
  assert.equal(allowed('ua','PUT'),null)
})

test('native IP Lookup follows the effective group and never grants local directory writes',()=>{
  const data=fixture()
  data.groups=[]
  data.bindings=[]
  Object.assign(data.user,{number:null,can_edit_iplookup:1})
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.ok(!canVisit(actor(),'/aliases'))
  data.aliasesReadable=true
  assert.ok(canVisit(actor(),'/aliases'))
  assert.equal(apiRights('/api/aliases','PUT',{},false,false,actor()),null)
  for (const method of ['GET','PUT']) {
    assert.deepEqual(apiRights('/api/native-aliases',method,{},false,false,actor()),['aliases'])
    assert.equal(apiRights('/api/native-aliases',method,{},true,false,actor()),null)
    assert.equal(apiRights('/api/native-aliases',method,{},false,true,actor()),null)
  }
  data.groups=[{...data.user,id:3,can_edit_iplookup:0}]
  assert.ok(canVisit(actor(),'/aliases'))
  data.user.id_group=3
  assert.ok(!canVisit(actor(),'/aliases'))
  data.groups[0]!.can_edit_iplookup=1
  data.user.can_edit_iplookup=0
  assert.ok(canVisit(actor(),'/aliases'))
  data.bindings=[{groupId:3,sensor:41}]
  assert.ok(!canVisit(actor(),'/aliases'))
})

test('native descriptions accept standard UTF-8 titles and reject other columns, markup and invalid ids',()=>{
  const change={id:1,name:' Отчёт #1 (RTP) ',previous:null}
  assert.equal(nativeReportRename.parse(change).name,'Отчёт #1 (RTP)')
  for(const patch of [{id:0},{id:'1'},{id:1.9},{disable:0},{owner_uid:8},{private:1},{previous:undefined},
    {name:'  '},{name:'x'.repeat(256)},{name:'<b>Test</b>'},{name:'x\ny'},{name:'🚀'}])
    assert.equal(nativeReportRename.safeParse({...change,...patch}).success,false)
})

test('native direction needs readable roles and full CDR access, without local directory access',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  const actor=()=>nativeSession(data,ip,password)!.identity
  const offered=()=>cdrColumnsFor(actor()).some(c=>c.key==='direction')
  assert.equal(offered(),false)
  data.ipRoles=true
  assert.ok(offered())
  assert.ok(!actor().grants.includes('directories'))
  assert.ok(!cdrColumnsFor({...actor(),numberMask:'hidden'}).some(c=>c.key==='direction'))
  data.user.simple_cdr=1
  assert.equal(offered(),false)
  data.user.simple_cdr=0
  data.user.can_cdr=0
  assert.equal(offered(),false)
})

test('native report assignments validate principal kind, preserve independent read/write and reject stale edits',()=>{
  assert.equal(reportAccessQuery.parse({id:'17'}).id,17)
  for(const id of ['0','01','-1','1 OR 1','2147483648']) assert.ok(!reportAccessQuery.safeParse({id}).success)
  const revision='e'.repeat(64)
  const grants=reportGrants([{user_id:2,group_id:null,type:'user_r'},{user_id:2,group_id:null,type:'user_w'}])
  const before={revision,grants,users:[{id:2,name:'User'}],groups:[{id:2,name:'Group'}]}
  const change=reportAccessChange.parse({revision,grants:[{id:2,type:'group_w'},grants[0]]})
  assert.deepEqual(reportGrantChanges(before,change),{add:[{id:2,type:'group_w'}],remove:[grants[1]]})
  assert.throws(()=>reportGrantChanges({...before,groups:undefined},change),{statusCode:403})
  assert.throws(()=>reportGrantChanges({...before,users:[]},change),{statusCode:403})
  assert.throws(()=>reportGrantChanges({...before,revision:'b'.repeat(64)},change),{statusCode:409})
  for(const patch of [{revision:null},{private:0},{owner_uid:8},{grants:[grants[0],grants[0]]},
    {grants:[{type:'user_w',id:0}]},{grants:[{type:'user',id:3}]}])
    assert.ok(!reportAccessChange.safeParse({...change,...patch}).success)
  for (const row of [{type:null,user_id:2,group_id:null},{type:'user_w',user_id:null,group_id:2},
    {type:'group_r',user_id:2,group_id:2}]) assert.throws(()=>reportGrants([row]),{statusCode:409})
  const row={type:'user_w',user_id:2,group_id:null}
  assert.throws(()=>reportGrants([row,row]),{statusCode:409})
})

test('report owner and privacy changes have separate privileges and never accept other report fields',async()=>{
  const revision='c'.repeat(64)
  const before={revision,owner:7,private:true,canSetPrivate:true,users:[{id:2,name:'Alice'}]}
  assert.deepEqual(reportSettingsPatch(before,{revision,owner:2,private:false}),{owner:before.users[0],privacy:false})
  assert.deepEqual(reportSettingsPatch({...before,users:undefined},{revision,private:false}),{owner:undefined,privacy:false})
  assert.deepEqual(reportSettingsPatch({...before,canSetPrivate:false},{revision,owner:2}),{owner:before.users[0],privacy:undefined})
  assert.throws(()=>reportSettingsPatch(before,{revision:'b'.repeat(64),private:false}),{statusCode:409})
  assert.throws(()=>reportSettingsPatch(before,{revision,owner:9}),{statusCode:403})
  assert.throws(()=>reportSettingsPatch({...before,users:undefined},{revision,owner:2}),{statusCode:403})
  assert.throws(()=>reportSettingsPatch({...before,owner:null},{revision,private:false}),{statusCode:403})
  assert.throws(()=>reportSettingsPatch({...before,canSetPrivate:false},{revision,private:false}),{statusCode:403})
  assert.ok(reportSettingsChange.safeParse({revision,private:false}).success)
  for(const patch of [{},{owner:0},{owner:null},{owner:'7'},{owner:2147483648},{private:1},
    {owner:3,owner_name:'wrong'},{private:true,disable:0},{owner:2,use_user_restriction:0},{owner:7,grants:[]}])
    assert.ok(!reportSettingsChange.safeParse({revision,...patch}).success)
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,is_admin:1,can_reports_edit:1,create_only_private_reports:0})
  const columns=Object.entries({
    daily_reports:'id descr private owner_uid owner_uid_custom_login owner_name use_user_restriction report_type disable timezone last_run_at report_last_days',
    daily_reports_users_groups:'daily_reports_id type user_id group_id',
    users:'name can_reports_edit create_only_private_reports',
    groups:'can_reports_edit create_only_private_reports',
  }).flatMap(([source,keys])=>keys.split(' ').map(col=>({source,col})))
  const allow=(keys:string[])=>{data.reportTables=nativeReportTables(columns.map(c=>({...c,can_update:keys.includes(c.col)?'1':'0'})))}
  const actor=()=>nativeSession(data,ip,password)!.identity
  const rights=(method='PUT',masked=false)=>apiRights('/api/native-report-settings',method,{id:'1'},false,masked,actor())
  allow(['owner_uid'])
  assert.equal(rights(),null)
  allow(['owner_uid','owner_name'])
  assert.deepEqual(actor().nativeActions?.reportSettings,{admin:true,transfer:true,privacy:false})
  assert.deepEqual(rights('GET'),['users','groups'])
  assert.equal(rights('POST'),null)
  assert.equal(rights('PUT',true),null)
  await assert.rejects(nativeReportSettings(null as never,{...actor(),restricted:true},1),{statusCode:403})
  data.user.is_admin=0
  assert.equal(rights(),null)
  allow(['owner_uid','owner_name','private'])
  assert.deepEqual(actor().nativeActions?.reportSettings,{admin:false,transfer:false,privacy:true})
  assert.deepEqual(rights(),[])
  data.user.create_only_private_reports=1
  assert.equal(rights(),null)
  data.groups=[{...data.user,id:3,create_only_private_reports:0}]
  data.user.id_group=3
  assert.deepEqual(rights(),[])
  data.groups[0]!.create_only_private_reports=1
  assert.equal(rights(),null)
  data.groups[0]!.can_reports_edit=0
  data.groups[0]!.create_only_private_reports=0
  assert.equal(rights(),null)
})

test('native RTP drafts accept one address and a daily time, never an owner, type or activation flag',()=>{
  const body={name:' Тест RTP ',time:'23:59',days:1,private:true,useRestrictions:true,email:'example@example.invalid'}
  assert.equal(nativeReportCreate.parse(body).name,'Тест RTP')
  assert.equal(nativeReportCreate.parse({...body,days:365}).days,365)
  for(const patch of [{name:'<b>'},{time:'24:00'},{time:'12:60'},{days:0},{days:366},{days:1.5},
    {email:'a@example.org\nb@example.org'},{email:'a@example.org,b@example.org'},
    {private:0},{useRestrictions:null},{disable:0},{owner_uid:1},{report_type:14}])
    assert.equal(nativeReportCreate.safeParse({...body,...patch}).success,false)
})

test('report creation needs all insert privileges and the effective privacy policy',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,is_admin:1,can_reports_edit:1})
  const columns = Object.entries({
    daily_reports:'id descr private owner_uid owner_name use_user_restriction report_type disable timezone last_run_at report_last_days email at_or_every at_hour at_min send_pdf send_if',
    daily_reports_users_groups:'daily_reports_id type user_id group_id',
    users:'can_reports_edit create_only_private_reports',
    groups:'can_reports_edit create_only_private_reports',
  }).flatMap(([source,keys])=>keys.split(' ').map(col=>({source,col,can_insert:1})))
  const actor=()=>nativeSession(data,ip,password)!.identity
  const allowed=(view='definitions',masked=false)=>apiRights('/api/native-reports','POST',{view},false,masked,actor())
  data.reportTables=nativeReportTables(columns)
  assert.equal(allowed(),null)
  data.user.create_only_private_reports=0
  assert.deepEqual(actor().nativeActions?.reportCreate,{privateOnly:false,admin:true})
  const access=(method:string,masked=false)=>apiRights('/api/native-report-access',method,{id:'7'},false,masked,actor())
  assert.deepEqual(access('GET'),['users','groups'])
  assert.deepEqual(access('PUT'),['users','groups'])
  assert.equal(access('POST'),null)
  assert.equal(access('GET',true),null)
  assert.deepEqual(allowed(),[])
  assert.equal(allowed('sent'),null)
  assert.equal(allowed('definitions',true),null)
  assert.equal(actor().nativeActions?.reportRename,undefined)
  data.groups=[{...data.user,id:3,is_admin:0,create_only_private_reports:1}]
  assert.deepEqual(actor().nativeActions?.reportCreate,{privateOnly:false,admin:true})
  assert.deepEqual(access('PUT'),['users','groups'])
  data.user.id_group=3
  assert.deepEqual(actor().nativeActions?.reportCreate,{privateOnly:true,admin:false})
  assert.deepEqual(access('PUT'),[])
  data.groups[0]!.can_reports_edit=0
  assert.equal(access('GET'),null)
  assert.equal(allowed(),null)
  data.groups[0]!.can_reports_edit=1
  data.reportTables=nativeReportTables(columns.map(c=>c.col==='disable'?{...c,can_insert:0}:c))
  assert.equal(allowed(),null)
  assert.equal(actor().nativeActions?.reportDefinitions,true)
  data.reportTables=nativeReportTables(columns.filter(c=>c.source!=='users'))
  assert.equal(allowed(),null)
})

test('native definitions and sent reports need independent grants and all ACL columns',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{can_cdr:0,can_reports_edit:1,can_reports_show_sent:0,can_report_functions:0})
  const actor=()=>nativeSession(data,ip,password)!.identity
  const allowed=(view:string,method='GET')=>apiRights('/api/native-reports',method,{view},true,false,actor())
  const columns = Object.entries({
    daily_reports:'id descr private owner_uid owner_uid_custom_login report_type disable timezone last_run_at report_last_days',
    daily_reports_users_groups:'daily_reports_id type user_id group_id',
    daily_reports_sended:'id daily_reports_id day send_time subject send_email',
  }).flatMap(([source,keys])=>keys.split(' ').map(col=>({source,col})))
  assert.equal(allowed('definitions'),null)
  for(const key of ['group_id','user_id','type','private','owner_uid']) {
    data.reportTables=nativeReportTables(columns.filter(c=>c.col!==key))
    assert.deepEqual(data.reportTables,{definitions:false,sent:false})
  }
  data.reportTables=nativeReportTables(columns)
  assert.ok(canVisit(actor(),'/reports'))
  assert.deepEqual(allowed('definitions'),[])
  assert.equal(allowed('sent'),null)
  assert.equal(allowed('definitions','POST'),null)
  assert.equal(allowed('other'),null)
  assert.equal(allowed('definitions','PUT'),null)
  data.reportTables=nativeReportTables(columns.map(c=>({...c,can_write:c.col==='descr'?'1':'0'})))
  assert.deepEqual(allowed('definitions','PUT'),[])
  assert.equal(allowed('sent','PUT'),null)
  assert.equal(apiRights('/api/native-reports','PUT',{view:'definitions'},false,true,actor()),null)
  assert.equal(apiRights('/api/native-reports','GET',{view:'definitions'},false,true,actor()),null)
  assert.equal(apiRights('/api/reports','POST',{},true,false,actor()),null)
  assert.ok(!actor().grants.includes('reports'))
  data.groups=[{...data.user,id:3,can_reports_edit:0,can_reports_show_sent:1}]
  assert.equal(allowed('sent'),null)
  data.user.id_group=3
  assert.deepEqual(allowed('sent'),[])
  assert.equal(allowed('definitions'),null)
  assert.equal(allowed('definitions','PUT'),null)
  data.reportTables=nativeReportTables(columns.filter(c=>c.col!=='send_email'))
  assert.deepEqual(data.reportTables,{definitions:true,sent:false})
  assert.equal(allowed('sent'),null)
  assert.equal(canVisit(actor(),'/reports'),false)
  assert.equal(nativeReportRequest.parse({view:'sent'}).page,1)
  for (const patch of [{page:'0'},{page:'-1'},{page:'100000'},{uid:1},{view:'archive'}])
    assert.equal(nativeReportRequest.safeParse({view:'sent',...patch}).success,false)
})

test('Report Generator is independent of CDR, scheduled reports and their history',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{is_admin:0,number:null,can_cdr:0,can_reports_edit:1,can_reports_show_sent:1,can_graphs:1})
  const actor=()=>nativeSession(data,ip,password)!.identity
  const allowed=(path='/api/reports',method='POST')=>{
    const user=actor()
    const rights=apiRights(path,method,{},!!user.restricted,false,user)
    return !!rights && rights.every(k=>user.grants.includes(k))
  }
  assert.ok(!allowed() && !canVisit(actor(),'/reports'))
  data.user.can_report_functions=1
  assert.ok(allowed() && canVisit(actor(),'/reports'))
  assert.ok(!canVisit(actor(),'/calls') && !allowed('/api/calls/export'))
  assert.ok(!allowed('/api/reports','GET'))
  for(const path of ['/api/reports/schedule','/api/reports/1-1','/api/storage/reports','/api/scheduler/reports']) {
    assert.ok(!allowed(path,'GET') && !allowed(path,'PUT'))
  }
  assert.ok(!canVisit(actor(),'/storage') && !canVisit(actor(),'/scheduler'))
  data.user.id_group=3
  data.groups=[{...data.user,id:3,can_report_functions:0,can_cdr:1}]
  assert.ok(!allowed() && canVisit(actor(),'/calls'))
  data.user.can_report_functions=0
  Object.assign(data.groups[0]!,{can_report_functions:1,domain:'one.example'})
  assert.ok(allowed() && actor().restricted)
  data.user.id_group=null
  assert.ok(!allowed())
  assert.deepEqual(apiRights('/api/reports','POST',{}),null)
})

test('native CDR CSV follows can_cdr without granting the diagnostic report or other exports',()=>{
  const data=fixture()
  data.user.can_cdr=0
  const allowed=()=>{
    const actor=nativeSession(data,ip,password)!.identity
    const rights=apiRights('/api/calls/export','POST',{},true,false,actor)
    assert.ok(!actor.grants.includes('export'))
    assert.equal(apiRights('/api/calls/export','GET',{},true,false,actor),null)
    return rights?.every(key=>actor.grants.includes(key))
  }
  assert.equal(allowed(),false)
  data.user.id_group=3
  assert.equal(allowed(),true)
  data.groups[0]!.simple_cdr=1
  assert.equal(allowed(),true)
  assert.deepEqual(apiRights('/api/calls/export','POST',{}),null)
})

test('simple CDR exposes a list and independent audio actions without diagnostic access',()=>{
  const data=fixture()
  data.user.simple_cdr=1
  data.user.can_download_audio=0
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.ok(actor().nativeActions?.simpleCdr && actor().nativeActions?.hideCdrGroups)
  assert.ok(!actor().grants.some(k=>['writeNotes','details','deleteCdr','wav'].includes(k)))
  assert.ok(actor().grants.includes('play'))
  const route=(path:string,query={})=>apiRights('/api/calls/'+path,'GET',query,true,false,actor())
  assert.deepEqual(route('7/audio'),['calls','play'])
  assert.deepEqual(route('7/audio',{download:'1'}),['calls','wav'])
  for(const path of ['summary','templates','7/record','7/sip','7/rtp','7/pcap','7/notes']) assert.equal(route(path),null)
  data.user.id_group=3
  assert.equal(actor().nativeActions?.simpleCdr,undefined)
  data.groups[0]!.simple_cdr=1
  assert.equal(route('7/record'),null)
})

test('no_rtp applies to CDR captures independently of explicit audio rights',()=>{
  const data=fixture()
  data.groups[1]!.anon_pcap_download=0
  data.user.no_rtp=1
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.equal(actor().nativeActions?.noRtp,true)
  assert.ok(actor().grants.includes('pcap') && actor().grants.includes('play'))
  assert.equal(apiRights('/api/calls/1/pcap-ip','GET',{},false,false,actor()),null)
  data.user.id_group=3
  assert.equal(actor().nativeActions?.noRtp,undefined)
  data.groups[0]!.no_rtp=1
  data.groups[0]!.can_play_audio=0
  assert.equal(actor().nativeActions?.noRtp,true)
  assert.ok(!actor().grants.includes('play'))
  data.groups[1]!.anon_pcap_download=1
  assert.ok(!actor().grants.includes('pcap'))
})

test('hiding CDR groups disables only the grouping endpoint for the effective profile',()=>{
  const data=fixture()
  data.user.hide_cdr_groups=1
  data.user.can_graphs=1
  const allowed=(path:string)=>apiRights(path,'POST',{},true,false,nativeSession(data,ip,password)!.identity)
  assert.equal(allowed('/api/calls/summary'),null)
  assert.deepEqual(allowed('/api/calls'),['calls'])
  assert.deepEqual(allowed('/api/calls/chart-panel'),['calls','charts'])
  data.user.id_group=3
  assert.deepEqual(allowed('/api/calls/summary'),['calls'])
  data.groups[0]!.hide_cdr_groups=1
  assert.equal(allowed('/api/calls/summary'),null)
  data.user.id_group=0
  data.user.hide_cdr_groups=0
  assert.deepEqual(allowed('/api/calls/summary'),['calls'])
})

test('connected CDRs use the current viewer and the primary profile, including group zero',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{is_admin:1,id_group:0,number:null,show_only_connected_calls:1,can_write_cdr:1})
  const session=()=>nativeSession(data,ip,password)!
  const restricted=session()
  assert.equal(restricted.identity.nativeActions?.connectedOnly,true)
  assert.equal(restricted.identity.scopes?.[0]?.connectedOnly,true)
  assert.equal(restricted.identity.restricted,true)
  assert.ok(restricted.identity.grants.includes('calls'))
  assert.ok(!restricted.identity.grants.some(k=>['users','audit','deleteCdr'].includes(k)))
  assert.deepEqual(nativeAuthorScopes(data),[])
  data.user.show_only_connected_calls=0
  assert.notEqual(session().version,restricted.version)
  assert.ok(session().identity.grants.includes('users'))
  data.groups=[{...data.user,id:3,show_only_connected_calls:1,number:'500'}]
  assert.equal(session().identity.scopes,undefined)
  data.user.id_group=3
  assert.equal(session().identity.scopes?.[0]?.connectedOnly,true)
  assert.equal(nativeAuthorScopes(data)?.[0]?.numbers,'500')
  assert.equal(nativeAuthorScopes(data)?.[0]?.connectedOnly,undefined)
  data.user.show_only_connected_calls=1
  data.groups[0]!.show_only_connected_calls=0
  assert.equal(session().identity.nativeActions?.connectedOnly,undefined)
  data.groups[0]!.show_only_connected_calls='1'
  assert.equal(nativeAuthorScopes(data),null)
  assert.equal(session(),null)
})

test('fresh GUI administrator has full module access even with zero action flags',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,is_admin:1,can_register:0,can_graphs:0,can_activecalls:0,
    can_alerts_edit:0,can_report_functions:0,can_capture_rules:0,can_tracker:0,can_audit:0})
  data.alertTables={edit:true,sent:true}
  data.tracker=true
  data.aliasesReadable=true
  const actor=()=>nativeSession(data,ip,password)!.identity
  for(const path of ['/registrations','/concurrent','/live','/tickets','/reports','/alerts','/capture','/aliases'])
    assert.ok(canVisit(actor(),path),path)
  assert.equal(actor().nativeActions?.auditMode,0)
  assert.equal(data.user.can_register,0)
  data.user.anon_pcap_download=1
  assert.ok(!actor().grants.includes('pcap'))
  assert.ok(!actor().grants.includes('users'))
  data.user.blocked=1
  assert.equal(nativeSession(data,ip,password),null)
})

test('native pages and API grant only shared database views and respect group restrictions',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,is_admin:1})
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.equal(canVisit(actor(),'/system'),false)
  for(const path of ['/dashboard','/summary','/network','/prefixes','/geoip','/cdr-headers','/scheduler','/storage'])
    assert.ok(canVisit(actor(),path),path)
  for(const path of ['/api/scheduler/alerts','/api/storage/reports','/api/system','/api/directories/prefixes','/api/calls/1/dtmf'])
    assert.ok(apiRights(path,'GET',{},false,false,actor())?.every(k=>actor().grants.includes(k)),path)
  for (const path of ['/api/dashboard-layouts','/api/network-layouts','/api/directories/mail','/api/system'])
    assert.equal(apiRights(path,'PUT',{},false,false,actor()),null)
  data.groups=[{...data.user,id:3,is_admin:0,can_dashboard:1,can_graphs:1,can_svg_paint:1}]
  data.user.id_group=3
  for (const path of ['/scheduler','/storage','/system','/prefixes']) assert.ok(!canVisit(actor(),path))
  assert.ok(!actor().grants.includes('dtmfDigits'))
  for (const path of ['/summary','/dashboard','/network']) assert.ok(canVisit(actor(),path))
  data.groups[0]!.ip='192.0.2.3'
  for (const path of ['/summary','/dashboard','/network']) assert.ok(!canVisit(actor(),path))
})

test('native scheduler distinguishes configuration from execution and mail delivery',()=>{
  const row={id:1,descr:'Test',disable:0,last_run_at:'2026-01-01 05:20:00',every_min:30,at_hour:5,at_min:2}
  const job=nativeJob('reports',row)
  assert.equal(job.clock,'05:02 UTC')
  assert.equal(job.last,Date.UTC(2026,0,1,5,20))
  assert.equal(job.result,null)
  const alert=nativeJob('alerts',{...row,disable:1})
  assert.equal(alert.minutes,30)
  assert.equal(alert.enabled,false)
  assert.notEqual(job.id,alert.id)
})

test('native administrators inherit only from the effective unrestricted profile',()=>{
  const data=fixture()
  data.user.is_admin=1
  data.user.number=null
  data.bindings=[]
  data.groups=[]
  const rights=()=>nativeSession(data,ip,password)!.identity.grants
  assert.ok(rights().includes('users') && rights().includes('groups'))
  assert.ok(!rights().includes('audit'))
  data.auditReadable=true
  assert.ok(rights().includes('audit'))
  data.user.is_admin=0
  data.user.can_audit=2
  assert.ok(!rights().includes('audit'))
  assert.ok(!rights().includes('users'))
  data.groups=[{...data.user,id:3,is_admin:1}]
  assert.ok(!rights().includes('groups'))
  data.user.id_group=3
  assert.ok(rights().includes('groups'))
  data.groups[0]!.number='50%'
  assert.ok(!rights().includes('groups'))
  data.groups[0]!.number=null
  data.groups[0]!.is_admin=0
  data.user.is_admin=1
  assert.ok(!rights().includes('groups'))
})

test('native audit mode comes from the effective profile, never from extra memberships',()=>{
  const data=fixture()
  data.user.can_audit=1
  data.groups[0]!.can_audit=2
  data.groups[1]!.can_audit=0
  const current=()=>nativeSession(data,ip,password)?.identity.nativeActions?.auditMode
  assert.equal(current(),1)
  data.user.id_group=3
  assert.equal(current(),2)
  data.groups[0]!.can_audit=0
  assert.equal(current(),0)
  data.groups[0]!.can_audit=3
  assert.equal(current(),undefined)
})

test('audit replay follows the current CDR policy without logging the author in',()=>{
  const data=fixture()
  delete data.user.password
  assert.equal(nativeAuthorScopes(null),null)
  assert.deepEqual(nativeAuthorScopes(data)?.map(row=>[row.numbers,row.sensors]),[['50%','12,25']])
  data.user.id_group=3
  data.bindings.push({groupId:3,sensor:43})
  assert.deepEqual(nativeAuthorScopes(data)?.map(row=>[row.numbers,row.domains,row.sensors]),
    [['','one.example,two.example','12,25,43']])
  data.groups[0]!.can_cdr=0
  assert.equal(nativeAuthorScopes(data),null)
  data.groups[0]!.can_cdr=1
  data.user.blocked=1
  assert.equal(nativeAuthorScopes(data),null)
  data.user.blocked=0
  data.user.id_group=999
  assert.equal(nativeAuthorScopes(data),null)
  data.user.id_group=null
  data.user.vlan='23-40'
  assert.equal(nativeAuthorScopes(data),null)
})

test('native header restrictions select the primary profile and fail closed on a missing mapping',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[data.groups[0]!]
  const key='custom_header_1_1'
  const field={key,id:15,name:'Dept',field:'X-Dept'}
  data.headers={cdr:[field],message:[field]}
  Object.assign(data.user,{number:null,custom_headers_cdr:'[0,"custom_header_1_1:red%"]',
    can_livesniffer:1,can_messages:1,can_sip_msg:1})
  const current=nativeSession(data,ip,password)!
  assert.ok(current.identity.restricted)
  assert.equal(journalAccess(current.identity),'all')
  assert.ok(current.identity.grants.includes('registrations'))
  assert.deepEqual(current.identity.scopes?.[0]?.cdrHeaders,[{key,level:0,pattern:'red%'}])
  assert.ok(current.identity.grants.includes('live') && current.identity.grants.includes('listen'))
  for(const key of ['sniffer','users'] as const) assert.ok(!current.identity.grants.includes(key))
  data.user.id_group=3
  Object.assign(data.groups[0]!,{domain:null,custom_headers_message:'[0,"custom_header_1_1:blue"]'})
  const grouped=nativeAuthorScopes(data)
  assert.equal(grouped?.[0]?.cdrHeaders,undefined)
  assert.deepEqual(grouped?.[0]?.messageHeaders,[{key,level:0,pattern:'blue'}])
  Object.assign(data.groups[0]!,{can_activecalls_map:1,can_livesniffer:1,domain:'one.example'})
  const live=nativeSession(data,ip,password)!.identity
  assert.ok(canViewLiveMap(live) && live.grants.includes('live') && live.grants.includes('listen'))
  assert.ok(!live.grants.includes('sniffer'))
  data.groups[0]!.custom_headers_cdr=data.user.custom_headers_cdr
  const filtered=nativeSession(data,ip,password)!.identity
  assert.ok(canViewLiveMap(filtered) && filtered.grants.includes('live') && filtered.grants.includes('listen'))
  assert.ok(!filtered.grants.includes('sniffer'))
  assert.deepEqual(filtered.scopes?.[0]?.cdrHeaders,current.identity.scopes?.[0]?.cdrHeaders)
  Object.assign(data.groups[0]!,{can_activecalls:0,can_listen_active_call:0})
  const mapOnly=nativeSession(data,ip,password)!.identity
  assert.ok(canViewLiveMap(mapOnly) && !mapOnly.grants.includes('live') && !mapOnly.grants.includes('listen'))
  data.headers.message=[]
  assert.equal(nativeAuthorScopes(data),null)
  assert.equal(nativeSession(data,ip,password),null)
})

test('VLAN-only profiles are restricted, use the primary group and revoke on a tag change',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[data.groups[0]!]
  Object.assign(data.user,{number:null,vlan:'0',can_livesniffer:1,can_messages:1})
  Object.assign(data.groups[0]!,{domain:null,vlan:'-1\r\n12, 4094'})
  const initial=nativeSession(data,ip,password)!
  assert.ok(initial.identity.restricted)
  assert.deepEqual(initial.identity.scopes?.[0]?.vlans,[0])
  assert.deepEqual(nativeAuthorScopes(data)?.[0]?.vlans,[0])
  assert.ok(initial.identity.grants.includes('live'))
  assert.ok(initial.identity.grants.includes('registrations'))
  for(const key of ['sniffer','messages','users'] as const) assert.ok(!initial.identity.grants.includes(key))
  data.user.id_group=3
  assert.deepEqual(nativeAuthorScopes(data)?.[0]?.vlans,[-1,12,4094])
  const grouped=nativeSession(data,ip,password)!
  assert.deepEqual(grouped.identity.scopes?.[0]?.vlans,[-1,12,4094])
  data.groups[0]!.vlan='34'
  assert.notEqual(nativeSession(data,ip,password)?.version,grouped.version)
  data.groups[0]!.vlan='34,,12'
  assert.equal(nativeSession(data,ip,password),null)
  assert.equal(nativeAuthorScopes(data),null)
})

test('VLAN journal access needs both the corresponding native grant and a readable tag column',()=>{
  const data=fixture()
  Object.assign(data.user,{vlan:'12',can_messages:1,can_sip_msg:1})
  const identity=()=>nativeSession(data,ip,password)!.identity
  assert.equal(journalAccess(identity()),'none')
  data.vlanJournals={message:true,transactions:false}
  assert.equal(journalAccess(identity()),'messages')
  data.vlanJournals={message:false,transactions:true}
  assert.equal(journalAccess(identity()),'transactions')
  data.vlanJournals={message:true,transactions:true}
  assert.equal(journalAccess(identity()),'all')
  data.user.can_sip_msg=0
  assert.equal(journalAccess(identity()),'messages')
  data.user.can_messages=0
  data.user.can_register=0
  assert.equal(journalAccess(identity()),'none')
  assert.ok(!identity().grants.includes('registrations'))
})

test('additional memberships do not override the personal filters or action flags',()=>{
  const data = fixture()
  const profile = nativeSession(data,ip,password)!
  assert.deepEqual(profile.identity.grants,['calls','details','writeNotes','play','registrations','live','listen'])
  assert.deepEqual(profile.identity.scopes?.map(row=>[row.sensors,row.numbers,row.domains,row.ips]),
    [['12,25','50%','','']])
  assert.equal(profile.identity.provider,'voipmonitor')
  assert.equal(profile.identity.id,'gui:7')
  assert.ok(!JSON.stringify(profile).includes(String(data.user.password)))
  assert.equal(nativeSession(data,'198.51.100.1',password),null)
  assert.equal(nativeSession(data,ip,password+'a'),null)
  data.user.password=createHash('md5').update(password).digest('hex')
  assert.ok(nativeSession(data,ip,password))
  data.user.password='unsupported'
  assert.equal(nativeSession(data,ip,password),null)
})

test('a primary GUI group supplies permissions even if user flags were stored as zero',()=>{
  const data=fixture()
  Object.assign(data.user,{id_group:3,can_cdr:0,can_register:0,can_pcap:1,can_graphs:1})
  Object.assign(data.groups[0]!,{can_cdr:1,can_register:1,can_pcap:0,can_graphs:0})
  data.groups.pop()
  data.bindings=data.bindings.filter(b=>b.groupId===null)
  const actor=nativeSession(data,ip,password)!.identity
  assert.ok(actor.grants.includes('calls') && actor.grants.includes('registrations'))
  assert.ok(!actor.grants.includes('pcap') && !actor.grants.includes('charts'))
  assert.equal(actor.scopes?.[0]?.numbers,'')
  assert.equal(actor.scopes?.[0]?.domains,'one.example,two.example')
  data.user.blocked=1
  assert.equal(nativeSession(data,ip,password),null)
  data.user.blocked=0
  data.user.id_group=99
  assert.equal(nativeSession(data,ip,password),null)
})

test('only the primary group supplies action flags when extra memberships disagree',()=>{
  const data=fixture()
  Object.assign(data.user,{id_group:3,can_cdr:0,can_register:0})
  data.groups[1]!.can_cdr=0
  const actor=nativeSession(data,ip,password)!.identity
  assert.ok(actor.grants.includes('calls') && actor.grants.includes('registrations'))
  assert.ok(!actor.grants.includes('writeNotes'))
  assert.equal(actor.scopes?.length,1)
  assert.equal(actor.scopes?.[0]?.ips,'')
})

test('switching to and from an unfiltered primary group revokes the old CDR session and changes audit visibility',async()=>{
  const data=fixture()
  data.bindings=[]
  data.groups[0]!.domain=null
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  const personal=await login()
  assert.equal(store.identify(personal)?.scopes?.[0]?.numbers,'50%')
  data.user.id_group=3
  assert.equal(await store.refresh(personal,ip),null)
  const grouped=await login()
  assert.equal(store.identify(grouped)?.scopes,undefined)
  assert.deepEqual(nativeAuthorScopes(data),[])
  data.user.id_group=0
  assert.equal(await store.refresh(grouped,ip),null)
  assert.equal(store.identify(grouped),null)
  assert.equal(store.identify(await login())?.scopes?.[0]?.numbers,'50%')
  assert.equal(nativeAuthorScopes(data)?.[0]?.numbers,'50%')
})

test('personal and primary sensors are combined once, additional bindings are never included',()=>{
  const data=fixture()
  data.user.id_group=3
  data.bindings=[{groupId:null,sensor:41},{groupId:3,sensor:41},{groupId:3,sensor:42},{groupId:5,sensor:43}]
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.equal(actor().scopes?.[0]?.sensors,'41,42')
  data.groups[0]!.domain=null
  assert.equal(actor().scopes?.[0]?.numbers,'')
  data.bindings=[{groupId:5,sensor:43}]
  assert.equal(actor().scopes,undefined)
  data.user.id_group=null
  assert.equal(actor().scopes?.[0]?.sensors,'')
  assert.equal(actor().scopes?.[0]?.numbers,'50%')
  data.groups[1]!.blocked=1
  assert.equal(nativeSession(data,ip,password),null)
})

test('native CDR deletion requires both flags on the effective profile and unrestricted visibility',()=>{
  const data=fixture()
  data.bindings=[]
  data.groups=[]
  Object.assign(data.user,{number:null,is_admin:0,can_write_cdr:1})
  const allowed=()=>nativeSession(data,ip,password)!.identity.grants.includes('deleteCdr')
  assert.ok(allowed())
  data.user.can_cdr=0
  assert.ok(!allowed())
  data.user.id_group=3
  const group={...data.user,id:3,can_cdr:1,can_write_cdr:0}
  data.groups=[group]
  assert.ok(!allowed())
  group.can_write_cdr=1
  assert.ok(allowed())
  data.groups[0]!.number='50%'
  assert.ok(!allowed())
})

test('native fax, import, PCAP, sniffer and journal permissions remain independent',()=>{
  const data=fixture()
  data.groups=[]
  data.bindings=[]
  Object.assign(data.user,{number:null,is_admin:0,can_show_fax:0,can_upload_pcap:0,can_ss7:1,can_livesniffer:1})
  const get=()=>nativeSession(data,ip,password)!.identity
  const fax=()=>apiRights('/api/calls/1/fax','GET',{},false,false,get())
  assert.ok(get().grants.includes('pcap') && get().grants.includes('ss7') && get().grants.includes('sniffer'))
  assert.ok(!canVisit(get(),'/pcap-import') && !canViewFax(get()))
  assert.equal(fax(),null)
  Object.assign(data.user,{can_pcap:0,can_show_fax:1,can_upload_pcap:1,can_messages:1})
  assert.deepEqual(fax(),['calls','details'])
  assert.ok(!get().grants.includes('pcap') && canVisit(get(),'/pcap-import'))
  assert.equal(journalAccess(get()),'messages')
  assert.ok(!canReadMessageFile(get(),'MESSAGE') && !canReadMessageFile(get(),'OPTIONS'))
  Object.assign(data.user,{can_view_content_message:1,can_view_message_url:1})
  assert.ok(canReadMessageFile(get(),'MESSAGE'))
  data.user.can_sip_msg=1
  assert.equal(journalAccess(get()),'all')
  data.user.can_messages=0
  assert.equal(journalAccess(get()),'transactions')
  assert.ok(!canReadMessageFile(get(),'MESSAGE') && canReadMessageFile(get(),'NOTIFY'))
  data.user.domain='test.example'
  assert.ok(!get().grants.includes('sniffer') && !get().grants.includes('ss7'))
  assert.ok(!canVisit(get(),'/pcap-import'))
})

test('native number patterns and long lists remain scoped in sessions and audit replays',()=>{
  const data=fixture()
  data.user.number=['sales%42','%101',...Array.from({length:25},(_,i)=>String(500+i))].join('\n')
  const rule=nativeSession(data,ip,password)?.identity.scopes?.[0]
  assert.equal(rule?.numbers,data.user.number.replaceAll('\n',','))
  assert.deepEqual(nativeAuthorScopes(data),[rule])
  // Lists as the stock form stores them: its four separators, empty items, a lone % and the one-character mask.
  for(const [number,list] of [['%','%'],['100,,200','100,200'],['100;200','100,200'],['100 200','100,200'],[' 100 ','100'],
    ['100;200, 300\n\n8~1%\n','100,200,300,8~1%'],['10_1','10_1']] as const){
    data.user.number=number
    assert.equal(nativeSession(data,ip,password)?.identity.scopes?.[0]?.numbers,list,JSON.stringify(number))
  }
  for(const number of ['!401','100\t200','100|200',',;',' ']){
    data.user.number=number
    assert.equal(nativeSession(data,ip,password),null,JSON.stringify(number))
  }
  data.user.number=null
  for(const [domain,list] of [['anonymous%','anonymous%'],['a.example;b.example c_.example','a.example,b.example,c_.example']] as const){
    data.user.domain=domain
    assert.equal(nativeSession(data,ip,password)?.identity.scopes?.[0]?.domains,list)
  }
  for(const domain of ['%','_','a.example\tb.example']){
    data.user.domain=domain
    assert.equal(nativeSession(data,ip,password),null,JSON.stringify(domain))
  }
  data.user.domain=null
  // The sign-in address list uses the same separators.
  for(const [list,allowed] of [[ip+' 203.0.113.9',true],['203.0.113.9;'+ip,true],['203.0.113.9,'+ip+',',true],['203.0.113.9 203.0.113.10',false],[ip+'\t203.0.113.9',false]] as const){
    data.user.enable_login_ip=list
    assert.equal(!!nativeSession(data,ip,password),allowed,JSON.stringify(list))
  }
})

test('invalid whitespace in stored restrictions denies sessions and audit replay before normalization',()=>{
  for(const key of ['number','ip','domain','vlan'] as const) {
    for(const value of ['\t',' \t\r\n',';\t,']) {
      const data=fixture()
      data.user[key]=value
      assert.equal(nativeSession(data,ip,password),null,key)
      assert.equal(nativeAuthorScopes(data),null,key)
    }
  }
  for(const value of [ip+'\t','\t'+ip,'\u00a0'+ip]) {
    const data=fixture()
    data.user.enable_login_ip=value
    assert.equal(nativeSession(data,ip,password),null)
  }
})

test('native access rejects blocked, external and unsupported policies, including broken sensor references',()=>{
  for (const key of ['req_2fa','hasOtp','is_gsign_default','is_shib_default','is_ms_sign_default']) {
    const data=fixture()
    data.user[key]=1
    assert.equal(nativeSession(data,ip,password),null,key)
  }
  for (const [key,value] of Object.entries({blocked:1,password_expired:1,custom_headers_cdr:'header',
    custom_headers_message:'other',ip:'0.0.0.0/99', vlan:'4095',number:'!12',domain:'*.example',ip_with_proxy:2,
    password_expiration_days:366,logout_after_inactivity:65536,enable_login_ip:'bad',simple_cdr:2,no_rtp:2,
    max_bad_login_attempt:101,hide_cdr_groups:2,show_only_connected_calls:2})) {
    const data=fixture()
    data.groups[1]![key]=value
    assert.equal(nativeSession(data,ip,password),null,key)
  }
  const data=fixture()
  data.bindings.push({groupId:3,sensor:null})
  assert.equal(nativeSession(data,ip,password),null)
})

test('stock proxy TEXT values apply on the effective CDR profile and on audit replay',()=>{
  const data=fixture()
  data.user.id_group=3
  Object.assign(data.groups[0]!,{ip:'192.0.2.1\r\n198.51.100.0/24',number:'50%\n600',ip_number_domain_or:1})
  for(const flag of [null,0,1,'0','1','']){
    data.groups[0]!.ip_with_proxy=flag
    const scope=nativeSession(data,ip,password)?.identity.scopes?.[0]
    assert.equal(scope?.proxy,flag===1 || flag==='1')
    assert.equal(scope?.ips,'192.0.2.1,198.51.100.0/24')
    assert.equal(scope?.numbers,'50%,600')
    assert.equal(scope?.combine,'any')
    assert.deepEqual(nativeAuthorScopes(data),[scope])
  }
  for(const invalid of ['false','true',' ',2,'1,2']){
    data.groups[0]!.ip_with_proxy=invalid
    assert.equal(nativeSession(data,ip,password),null)
    assert.equal(nativeAuthorScopes(data),null)
  }
  // The stock form saves an empty string for an unchecked box. Other unknown values stay rejected.
  for(const empty of [null,'']) {
    Object.assign(data.groups[0]!,{ip:empty,ip_with_proxy:''})
    const scope=nativeSession(data,ip,password)?.identity.scopes?.[0]
    assert.deepEqual([scope?.proxy,scope?.ips,scope?.numbers],[false,'','50%,600'])
    data.groups[0]!.ip_with_proxy='true'
    assert.equal(nativeSession(data,ip,password),null)
  }
})

test('sign-in IPs come from the primary group or the personal profile, never an additional membership',()=>{
  const data=fixture()
  const allowed=(address=ip)=>!!nativeSession(data,address,password)
  const outside='203.0.113.17'
  data.groups[1]!.enable_login_ip=outside
  assert.ok(allowed())
  assert.ok(!allowed(outside))
  data.user.enable_login_ip=outside
  data.user.id_group=3
  for(const rule of [ip,'192.0.2.0/24',outside+', '+ip,outside+'\r\n192.0.2.0/24',null,'']){
    data.groups[0]!.enable_login_ip=rule
    assert.ok(allowed(),String(rule))
    assert.ok(allowed('::ffff:'+ip))
  }
  data.groups[0]!.enable_login_ip=outside
  data.user.enable_login_ip=ip
  assert.ok(!allowed())
  assert.ok(allowed(outside))
  assert.ok(!allowed('::1'))
  data.groups[0]!.enable_login_ip=null
  data.groups[1]!.enable_login_ip=' '
  assert.ok(!allowed(),'unsupported memberships still fail closed')
})

test('native failed login policy must be checked on the effective profile before access',()=>{
  assert.equal(nativeAttemptLimit(null,null),0)
  assert.equal(nativeAttemptLimit(null,4),4)
  assert.equal(nativeAttemptLimit(2,4),2)
  for(const n of [-1,101,2.5,'1',undefined])assert.equal(nativeAttemptLimit(n,null),null)
  const data=fixture()
  data.groups[1]!.max_bad_login_attempt=3
  assert.ok(nativeSession(data,ip,password))
  data.user.id_group=5
  assert.equal(nativeSession(data,ip,password),null)
  data.attemptLimit=2
  assert.equal(nativeSession(data,ip,password),null)
  data.attemptLimit=3
  assert.ok(nativeSession(data,ip,password))
  data.user.blocked=1
  assert.equal(nativeSession(data,ip,password),null)
})

test('native lock immediately revokes existing sessions including subscribed clients',async()=>{
  const data=fixture()
  data.attemptLimit=2
  data.user.max_bad_login_attempt=2
  let failures=0, notifications=0
  const store=identityStore(async(_,attempt)=>{
    if (attempt && attempt.password!==password && ++failures===2) data.user.blocked=1
    return data
  })
  const a=await store.login(ip,'example',password)
  const b=await store.login(ip,'example',password)
  store.watch(()=>notifications++)
  await assert.rejects(store.login(ip,'example','wrong'),{code:401})
  assert.ok(store.identify(a))
  assert.equal(notifications,0)
  await assert.rejects(store.login(ip,'example','wrong'),{code:401})
  assert.equal(store.identify(a),null)
  assert.equal(store.identify(b),null)
  assert.equal(notifications,1)
  await assert.rejects(store.login(ip,'example',password),{code:401})
})

test('ordinary GUI login records history without a lockout counter and refresh stays read-only',async()=>{
  const {user}=fixture()
  let write=true,repeat=true
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const {sql}=queries.at(-1)!
      if(sql.includes('from users where')) return {rows:[user]}
      if(write && sql.includes('join information_schema.tables t')) return {rows:
        ['user_id','time','type','addr','user_agent','bad_login_reason',...(repeat?['repeat_counter']:[])]
          .map(col=>({source:'users_history',col}))}
      return {rows:[]}
    }}],log:e=>{queries.push(e.query)},
  })
  const login=(pass=password,relogin=false,address=ip)=>readNativeAccount(db,'example',{ip:address,password:pass,agent:'Test',relogin})
  const writes=()=>queries.filter(q=>q.sql.startsWith('insert'))
  try {
    assert.ok(await login())
    assert.ok(await readNativeAccount(db,'example'))
    assert.equal(writes().length,1)
    assert.deepEqual(writes()[0]!.parameters,[7,'login',ip,'Test','none'])
    assert.match(writes()[0]!.sql,/on duplicate key update repeat_counter/)
    assert.ok(await login(password,true))
    assert.equal(await login('bad'),null)
    assert.equal(await login(password,false,'198.51.100.1'),null)
    assert.equal(writes()[1]!.parameters[1],'relogin')
    assert.equal(writes()[2]!.parameters[4],'bad_password')
    assert.equal(writes()[3]!.parameters[4],'blocked_address')
    assert.ok(!queries.some(q=>q.sql.startsWith('select repeat_counter')||q.sql.startsWith('update users')))
    repeat=false
    assert.ok(await login())
    assert.doesNotMatch(writes()[4]!.sql,/on duplicate/)
    write=false
    const readOnly=await login()
    assert.ok(nativeSession(readOnly,ip,password))
    assert.equal(nativeSession(readOnly,ip,'bad'),null)
    assert.equal(writes().length,5)
  } finally {await db.destroy()}
})

test('native history and audit 91 share a transaction and a failed audit cannot issue a session',async t=>{
  const {user}=fixture()
  const log=t.mock.method(console,'error',()=>{})
  const driver=new DummyDriver()
  const events:string[]=[]
  let query='',unavailable=false
  driver.rollbackTransaction=async()=>{events.push('rollback')}
  driver.commitTransaction=async()=>{events.push('commit')}
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      if(query.includes('from users where')) return {rows:[user]}
      if(query.includes('join information_schema.tables t')) return {rows:
        ['user_id','time','type','addr','user_agent','bad_login_reason'].map(col=>({source:'users_history',col}))}
      if(query.startsWith('insert into users_history')) events.push('history')
      if(query.startsWith('insert into audit_log')) {
        events.push('audit')
        if(unavailable) throw Error('SQL with sensitive data')
      }
      return {rows:[]}
    }}],log:e=>{query=e.query.sql;if(query.startsWith('insert into audit_log'))assert.equal(e.query.parameters[2],91)},
  })
  const store=identityStore((name,attempt)=>readNativeAccount(db,name,attempt))
  const login=()=>store.login(ip,'example',password)
  try {
    for (const mode of [1,2]) {
      user.can_audit=mode
      const session=await login()
      assert.deepEqual(events.splice(0),['history','audit','commit'])
      assert.ok(await store.refresh(session,ip))
      assert.deepEqual(events.splice(0),['commit'])
      store.logout(session)
    }
    unavailable=true
    await assert.rejects(login(),{message:'VoIPmonitor sign-in unavailable'})
    assert.deepEqual(events,['history','audit','rollback'])
    assert.deepEqual(log.mock.calls.map(c=>c.arguments),[['VoIPmonitor sign-in unavailable','audit_log login INSERT']])
  } finally {await db.destroy()}
})

test('lockout requires complete rights, serializes attempts and rolls back an incomplete block',async()=>{
  const data=fixture()
  const user={...data.user,max_bad_login_attempt:2}
  const fields=(source:string,cols:string,actions:string)=>cols.split(',').map(col=>({source,col,actions}))
  const rights=[
    ...fields('users','blocked,blocked_reason','update'),
    ...fields('users_history','user_id,time,type,addr,user_agent,bad_login_reason,reason','select,insert'),
    ...fields('users_history','repeat_counter','select,update'),
  ]
  const driver=new DummyDriver()
  let rollbacks=0, failed=false, prior=0
  driver.rollbackTransaction=async()=>{rollbacks++}
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!
      if(q.sql.includes('from users where')) return {rows:[user]}
      if(q.sql.includes('join information_schema.tables t')) return {rows:rights}
      if(q.sql.includes('from information_schema.columns')) return {rows:[{source:'users',col:'blocked'}]}
      if(q.sql.startsWith('select repeat_counter')) return {rows:[{repeat_counter:prior+1}]}
      if(q.sql.startsWith('update users')) return {rows:[],numAffectedRows:BigInt(1)}
      if(q.sql.includes("'block'") && failed) throw new Error('test history failure')
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  const read=(pass:string,relogin=false)=>readNativeAccount(db,'example',{ip,password:pass,agent:'Test',relogin})
  const writes=()=>queries.filter(q=>q.sql.startsWith('insert')||q.sql.startsWith('update'))
  try {
    const field=rights.pop()!
    await assert.rejects(read(password),/VoIPmonitor sign-in unavailable/)
    assert.equal(await read('wrong'),null)
    rights.push(field)
    assert.ok(await readNativeProfile(db,'example'))
    assert.equal(writes().length,0)
    assert.equal(await read('wrong'),null)
    assert.match(queries.find(q=>q.sql.includes('from users where'))!.sql,/for update/)
    assert.deepEqual(writes()[0]!.parameters,[7,'bad_login',ip,'Test','bad_password'])
    assert.match(writes()[0]!.sql,/on duplicate key update repeat_counter/)
    assert.equal(writes().length,1)
    assert.ok(await read(password,true))
    assert.deepEqual(writes()[1]!.parameters,[7,'relogin',ip,'Test','none'])
    prior=1
    failed=true
    await assert.rejects(read('wrong',true),/VoIPmonitor sign-in unavailable/)
    assert.equal(rollbacks,2)
    assert.deepEqual(writes()[2]!.parameters,[7,'bad_relogin',ip,'Test','bad_password'])
    assert.deepEqual(writes()[3]!.parameters,['Attempt to login with bad password (2x).',7])
    assert.ok(queries.every(q=>!q.parameters.includes('wrong')&&!q.parameters.includes(password)))
    failed=false
    const blocked=await read('wrong')
    assert.equal(blocked?.user.blocked,1)
    assert.equal(nativeSession(blocked,ip,password),null)
  } finally { await db.destroy() }
})

test('only the explicit user unblock clears the counter and a history failure rolls back the edit',async()=>{
  const admin={...fixture().user,is_admin:1,number:null,enable_login_ip:null}
  const actor=nativeSession({user:admin,groups:[],bindings:[]},ip)!.identity
  const user={...admin,id:8,username:'sample',blocked:1,is_admin:0}
  const columns=['blocked','blocked_reason','username','email','id_group','password','can_capture_rules','can_audit',...nativeGrantKeys]
  const rights=['users','groups'].flatMap(source=>columns.map(col=>({source,col,actions:'select,update'})))
  const history=['user_id','time','type','addr','user_agent','bad_login_reason','reason','repeat_counter']
    .map(col=>({source:'users_history',col,actions:'select,insert,update'}))
  let failed=false,rolledBack=0
  const driver=new DummyDriver()
  driver.rollbackTransaction=async()=>{rolledBack++}
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!
      if(q.sql.includes('join information_schema.tables t')) return {rows:[...rights,...history]}
      if(q.sql.includes('privileges as actions')) return {rows:rights}
      if(q.sql.includes('from users where')) return {rows:[admin]}
      if(q.sql.includes('from users order by')) return {rows:[admin,user]}
      if(q.sql.startsWith('update users')) return {rows:[],numAffectedRows:BigInt(1)}
      if(q.sql.includes("'unblock'") && failed) throw new Error('test history failure')
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  try {
    const {directory}=await nativeDirectory(db,actor,ip)
    const input={kind:'user',action:'unblock',id:8,revision:directory.revision}
    for(const override of [{id:0},{kind:'group'},{action:'block'},{grants:[]},{enabled:true},{revision:''}])
      assert.equal(nativeUpdate.safeParse({...input,...override}).success,false)
    const run=(override={})=>nativeDirectory(db,actor,ip,nativeUpdate.parse({...input,...override}),'Agent')
    assert.ok(directory.canUnblock)
    await assert.rejects(run({id:7}),{statusCode:403})
    await assert.rejects(run({revision:'0'.repeat(64)}),{statusCode:409})
    const field=history.pop()!
    await assert.rejects(run(),{statusCode:403})
    assert.ok(!queries.some(q=>q.sql.startsWith('update')))
    history.push(field)
    failed=true
    const before=rolledBack
    await assert.rejects(run(),{statusCode:503})
    assert.equal(rolledBack,before+1)
    assert.deepEqual(queries.at(-1)?.parameters,[8,ip,'Agent'])
    assert.match(queries.at(-2)!.sql,/set blocked=0,blocked_reason=null where id=\? and blocked=1/)
    failed=false
    assert.equal((await run()).changedId,'8')
    queries.length=0
    await nativeDirectory(db,actor,ip,nativeUpdate.parse({kind:'user',name:'sample',id:8,revision:directory.revision,
      enabled:true,email:null,group:null,grants:[],captureRules:0,auditMode:0}))
    assert.ok(queries.some(q=>q.sql.startsWith('update') && !q.sql.includes('blocked_reason')))
    assert.ok(!queries.some(q=>q.sql.includes('insert into users_history')))
    user.is_admin=1
    const blockedAdmin=(await nativeDirectory(db,actor,ip)).directory
    // Another administrator is editable, the signed-in one is not.
    assert.deepEqual(blockedAdmin.users.map(row=>[row.id,row.administrator,row.protected]),[[7,true,true],[8,true,false]])
    const edit=(id:number,extra={})=>nativeDirectory(db,actor,ip,nativeUpdate.parse({kind:'user',name:id===8?'sample':admin.username,id,
      revision:blockedAdmin.revision,enabled:true,email:null,group:null,grants:[],captureRules:0,auditMode:0,...extra}))
    await assert.rejects(edit(7,{administrator:true}),{statusCode:403})
    // This connection may not update is_admin: the flag can be kept, not cleared.
    await assert.rejects(edit(8),{statusCode:403})
    queries.length=0
    assert.equal((await edit(8,{administrator:true})).changedId,'8')
    assert.ok(queries.some(q=>q.sql.startsWith('update') && !q.sql.includes('is_admin')))
    rights.push({source:'users',col:'is_admin',actions:'select,update'})
    queries.length=0
    assert.equal((await edit(8)).changedId,'8')
    const demotion=queries.find(q=>q.sql.startsWith('update'))!
    assert.equal(demotion.parameters[[...demotion.sql.matchAll(/`(\w+)`=\?/g)].findIndex(m=>m[1]==='is_admin')],0)
    rights.pop()
    queries.length=0
    assert.equal((await run({revision:blockedAdmin.revision})).changedId,'8')
    assert.equal(queries.filter(q=>q.sql.startsWith('update')).length,1)
    assert.ok(queries.some(q=>q.sql.includes("'unblock'")))
  } finally { await db.destroy() }
})

test('password expiration uses the effective days, with an optional global fallback',()=>{
  assert.equal(passwordDays(null,null),0)
  assert.equal(passwordDays(null,20),20)
  assert.equal(passwordDays(2,20),2)
  assert.equal(passwordDays(365,null),365)
  for(const n of [-1,366,1.5,'1',undefined]) assert.equal(passwordDays(n,null),null)
  const data=fixture()
  data.user.password_expiration_days=2
  assert.equal(nativeSession(data,ip,password),null)
  data.expiry={days:2,since:'2026-12-01 01:00:00'}
  assert.ok(nativeSession(data,ip,password))
  data.user.password_expired=1
  assert.equal(nativeSession(data,ip,password),null)
})

test('password age is checked against history before access and at session refresh',async()=>{
  const {user}=fixture()
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  let settings:Record<string,number>[]=[]
  let visible=false, valid=true
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!.sql
      if(q.includes('from users where')) return {rows:[user]}
      if(q.includes('from users_settings')) return {rows:settings}
      if(q.includes('information_schema.columns') && visible)
        return {rows:['time','type','user_id'].map(col=>({source:'users_history',col}))}
      if(q.includes('from users_history')) return {rows:[{since:'2026-12-01 01:00:00',valid:valid?1:0}]}
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  const read=()=>readNativeProfile(db,'example')
  try {
    assert.ok(await read())
    settings=[{password_expiration_days:10,max_bad_login_attempt:0}]
    assert.equal(await read(),null)
    assert.ok(!queries.some(q=>q.sql.includes('from users_history')))
    visible=true
    const store=identityStore(read)
    const token=await store.login(ip,'example',password)
    assert.ok(await store.refresh(token,ip))
    const history=queries.find(q=>q.sql.includes('from users_history'))!
    assert.deepEqual(history.parameters,[10,7])
    assert.match(history.sql,/coalesce\(max\(case when type='password_change' then time end\),min\(time\)\)/)
    assert.match(history.sql,/datediff\(utc_date\(\),since\)<\? as valid/)
    assert.match(history.sql,/coalesce\(since,utc_timestamp\(\)\)/)
    assert.match(history.sql,/since<=utc_timestamp\(\)/)
    valid=false
    assert.equal(await store.refresh(token,ip),null)
    assert.ok(!store.identify(token))
    valid=true
    settings[0]!.max_bad_login_attempt=2
    assert.equal(await read(),null)
  } finally { await db.destroy() }
})

test('only an authorized first login can start a missing password lifetime',async()=>{
  const user={...fixture().user,password_expiration_days:10}
  const since='2026-12-01 01:00:00'
  let writable=false, entries=0, sql=''
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      if(sql.includes('from users where')) return {rows:[user]}
      if(sql.includes('from information_schema.columns c join')) return {rows:
        Array.from({length:writable?6:5},()=>({source:'users_history'}))}
      if(sql.includes('information_schema.columns'))
        return {rows:['time','type','user_id'].map(col=>({source:'users_history',col}))}
      if(sql.includes('from users_history')) return {rows:[{since,valid:entries?1:null,missing:entries?0:1}]}
      if(sql.startsWith('insert into users_history')) entries++
      return {rows:[]}
    }}],
    log:e=>{sql=e.query.sql},
  })
  const attempt={ip,password,agent:'Test'}
  const read=(input?:typeof attempt)=>readNativeAccount(db,'example',input)
  try {
    await assert.rejects(read(attempt),/VoIPmonitor sign-in unavailable/)
    assert.equal(await read({...attempt,password:'different'}),null)
    writable=true
    assert.equal(await read(),null)
    assert.equal(await read({...attempt,password:'different'}),null)
    assert.equal(await read({...attempt,ip:'198.51.100.1'}),null)
    assert.equal(entries,0)
    const first=nativeSession(await read(attempt),ip,password)
    assert.ok(first)
    assert.equal(entries,1)
    assert.equal(nativeSession(await read(),ip)?.version,first.version)
    assert.equal(nativeSession(await read(attempt),ip,password)?.version,first.version)
    assert.equal(entries,2)
  } finally { await db.destroy() }
})

test('mandatory renewal never issues a session and preserves every other login restriction',async()=>{
  const data=fixture()
  data.user.password_expired=1
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  await assert.rejects(login(),{code:401})
  data.renewalRequired=true
  await assert.rejects(login(),{code:428})
  assert.ok(mayRenewPassword(data,ip,password))
  assert.equal(nativeSession(data,ip,password),null)
  assert.equal(nativeAuthorScopes(data),null)
  assert.equal(mayRenewPassword(data,'203.0.113.1',password),false)
  assert.equal(mayRenewPassword(data,ip,'wrong'),false)
  for(const field of ['hasOtp','blocked','req_2fa','is_ms_sign_default','max_bad_login_attempt']){
    const user={...data.user,[field]:1}
    assert.equal(mayRenewPassword({...data,user},ip,password),false)
  }
  data.groups[0]!.blocked=1
  await assert.rejects(login(),{code:401})
  await assert.rejects(store.renew(ip,'example',password,password,'agent'),{code:401})
  data.groups[0]!.blocked=null
  data.user.password_expired=0
  data.expiry={days:5,since:'2026-10-01 10:00:00'}
  await assert.rejects(login(),{code:428})
  delete data.renewalRequired
  const token=await login()
  data.renewalRequired=true
  assert.equal(await store.refresh(token,ip),null)
})

test('renewal locks the profile, rechecks requirements and rolls back if history fails',async()=>{
  const user={...fixture().user,password_expired:1,hide_change_password:0}
  const driver=new DummyDriver()
  let rollbacks=0, inserts=0, writes=0, minimum=100, historyFails=true
  driver.rollbackTransaction=async()=>{rollbacks++}
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!
      if(q.sql.includes('from users where')) return {rows:[user]}
      if(q.sql.includes('from information_schema.columns c join')) return {rows:
        ['users','users_history','users_settings'].flatMap((source,i)=>Array.from({length:[2,6,5][i]!},()=>({source})))}
      if(q.sql.includes('from users_settings lock in share mode')) return {rows:[{password_min_length:minimum}]}
      if(q.sql.startsWith('update users')){
        writes++
        assert.ok(!q.parameters.includes(password))
        return {numAffectedRows:BigInt(1),rows:[]}
      }
      if(q.sql.startsWith('insert into users_history')){
        inserts++
        assert.deepEqual(q.parameters,[7,ip,'Test'])
        if(historyFails) throw new Error('test history failure')
      }
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  const renew=()=>renewNativePassword(db,'example',ip,password,password+'A5!','Test')
  try {
    assert.equal(await renew(),'invalid')
    assert.match(queries[0]!.sql,/for update/)
    minimum=12
    user.hide_change_password=1
    assert.equal(await renew(),'denied')
    assert.equal(writes,0)
    user.hide_change_password=0
    await assert.rejects(renew(),/test history failure/)
    assert.equal(writes,1)
    assert.equal(inserts,1)
    assert.equal(rollbacks,1)
    user.password_expired=0
    const actor=nativeSession({user,groups:[],bindings:[]},ip)!.identity
    const change=(current=password)=>renewNativePassword(db,'example',ip,current,password+'A5!','Test',actor.id)
    assert.equal(await change('wrong'),'denied')
    user.hide_change_password=1
    assert.equal(await change(),'denied')
    user.hide_change_password=0
    assert.equal(writes,1)
    await assert.rejects(change(),/test history failure/)
    assert.equal(writes,2)
    assert.equal(rollbacks,2)
    historyFails=false
    assert.equal(await renewNativePassword(db,'example',ip,password,password+'A5!','Test','gui:42'),'denied')
    assert.equal(await change(),actor.id)
    assert.equal(writes,3)
    assert.equal(inserts,3)
  } finally { await db.destroy() }
})

test('additional group timers neither deny access nor override personal or primary deadlines',()=>{
  const data=fixture()
  const extra=data.groups[1]!
  extra.logout_after_inactivity=2
  extra.relogin_after_inactivity=1
  const session=()=>nativeSession(data,ip,password)!
  assert.equal(session().idleMs,undefined)
  data.user.logout_after_inactivity=3
  assert.equal(session().idleMs,180000)
  assert.equal(session().reloginWindowMs,undefined)
  data.user.id_group=3
  assert.equal(session().idleMs,undefined)
  data.groups[0]!.relogin_after_inactivity=4
  assert.equal(session().idleMs,240000)
  assert.equal(session().reloginWindowMs,Infinity)
  assert.ok(nativeAuthorScopes(data))
  extra.relogin_after_inactivity='1'
  assert.equal(session(),null)
  assert.equal(nativeAuthorScopes(data),null)
  extra.relogin_after_inactivity=1
  extra.blocked=1
  assert.equal(session(),null)
})

test('native idle policy uses personal minutes or the primary group and rejects malformed timers',()=>{
  const data=fixture()
  data.groups=[]
  data.bindings=[]
  const session=()=>nativeSession(data,ip,password)
  assert.equal(session()?.idleMs,undefined)
  data.user.logout_after_inactivity=2
  assert.equal(session()?.idleMs,120000)
  data.groups=[{...fixture().groups[0]!,logout_after_inactivity:1}]
  data.user.id_group=3
  assert.equal(session()?.idleMs,60000)
  for(const value of [-1,1.2,'1',65536]) {
    data.groups[0]!.logout_after_inactivity=value
    assert.equal(session(),null)
  }
  data.groups[0]!.logout_after_inactivity=1
  data.user.relogin_after_inactivity=1
  assert.equal(session()?.reloginWindowMs,undefined)
  data.groups[0]!.logout_after_inactivity=null
  assert.equal(session()?.idleMs,undefined)
  data.groups[0]!.relogin_after_inactivity=-1
  assert.equal(session(),null)
})

test('inactivity closes the session even with continuous reads, and notifies the socket watcher',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const data=fixture()
  data.user.logout_after_inactivity=1
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  const idle=await login(),active=await login()
  let closes=0
  store.watch(()=>closes++)
  t.mock.timers.tick(45000)
  assert.equal((await store.refresh(idle,ip))?.name,'example')
  assert.equal(store.idleMs(idle),15000)
  assert.equal(store.activity(idle,'192.0.2.100'),false)
  assert.equal(store.activity(active,ip),true)
  t.mock.timers.tick(15000)
  assert.equal(closes,1)
  assert.equal(await store.refresh(idle,ip),null)
  assert.equal(store.activity(idle,ip),false)
  assert.equal(store.idleMs(active),45000)
  assert.equal(store.identify(active)?.name,'example')
  t.mock.timers.tick(45000)
  assert.equal(store.identify(active),null)
  assert.equal(closes,2)
  store.logout(active)
  assert.equal(closes,2)
})

test('operator activity cannot extend the absolute lifetime and a changed timer revokes access',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const data=fixture()
  data.user.logout_after_inactivity=480
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  const token=await login()
  t.mock.timers.tick(8*3600000-1)
  assert.equal(store.activity(token,ip),true)
  assert.equal(store.idleMs(token),1)
  t.mock.timers.tick(1)
  assert.equal(store.activity(token,ip),false)
  const next=await login()
  data.user.logout_after_inactivity=1
  assert.equal(await store.refresh(next,ip),null)
  data.user.logout_after_inactivity=0
  const plain=await login()
  assert.equal(store.activity(plain,ip),false)
  assert.equal(store.idleMs(plain),undefined)
})

test('relogin holds only a same-IP prompt and respects a later logout from the primary group',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const data=fixture()
  data.user.id_group=3
  data.user.logout_after_inactivity=1
  data.groups[0]!.relogin_after_inactivity=1
  data.groups[0]!.logout_after_inactivity=2
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  const token=await login()
  assert.equal(store.relogin(token,ip),undefined)
  t.mock.timers.tick(60000)
  assert.equal(store.identify(token),null)
  assert.equal(await store.refresh(token,ip),null)
  assert.equal(store.activity(token,ip),false)
  assert.equal(store.relogin(token,'192.0.2.20'),undefined)
  assert.deepEqual(store.relogin(token,ip),{name:'example',leftMs:60000})
  const renewed=await login()
  assert.notEqual(renewed,token)
  assert.equal(store.identify(token),null)
  t.mock.timers.tick(59999)
  assert.deepEqual(store.relogin(token,ip),{name:'example',leftMs:1})
  t.mock.timers.tick(1)
  assert.equal(store.relogin(token,ip),undefined)
  assert.ok(store.relogin(renewed,ip))
  store.logout(renewed)
  assert.equal(store.relogin(renewed,ip),undefined)
})

test('earlier logout or tied deadlines suppress relogin, activity moves both deadlines',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const data=fixture()
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  data.user.logout_after_inactivity=1
  for (const delay of [1,2]) {
    data.user.relogin_after_inactivity=delay
    const token=await login()
    t.mock.timers.tick(60000)
    assert.equal(store.identify(token),null)
    assert.equal(store.relogin(token,ip),undefined)
  }
  data.user.logout_after_inactivity=null
  data.user.relogin_after_inactivity=1
  const token=await login()
  t.mock.timers.tick(50000)
  assert.equal(store.activity(token,ip),true)
  t.mock.timers.tick(50000)
  assert.equal(store.relogin(token,ip),undefined)
  t.mock.timers.tick(10000)
  assert.deepEqual(store.relogin(token,ip),{name:'example',leftMs:8*3600000-110000})
  data.user.blocked=1
  await assert.rejects(login(),{code:401})
  assert.equal(store.identify(token),null)
  t.mock.timers.tick(8*3600000)
  assert.equal(store.relogin(token,ip),undefined)
})

test('voluntary second-factor enrollment rejects password-only login and revokes an open session',async()=>{
  const data=fixture()
  const store=identityStore(async()=>data)
  const login=()=>store.login(ip,'example',password)
  data.user.hasOtp='0'
  const token=await login()
  data.user.hasOtp='1'
  assert.equal(data.user.req_2fa,0)
  assert.equal(await store.refresh(token,ip),null)
  assert.equal(store.identify(token),null)
  await assert.rejects(login(),{code:401})
  delete data.user.hasOtp
  await assert.rejects(login(),{code:401})
})

test('native sessions revalidate all grants, reject local paths and suspend on DB failure',async()=>{
  let data=fixture(), unavailable=false, closed=0
  const store=identityStore(async name=>{
    if (unavailable) throw Error('unavailable')
    return name==='example' ? data : null
  })
  store.watch(()=>closed++)
  assert.equal(store.identify(''),null)
  await assert.rejects(store.login(ip,'unknown',password),{code:401})
  const login=()=>store.login(ip,'example',password)
  const token=await login()
  assert.equal((await store.refresh(token,ip))?.name,'example')
  assert.equal(await store.refresh(token,'192.0.2.12'),null)
  await assert.rejects(store.password(token,ip,password,password),{code:403})
  data.groups[1]!.can_cdr=0
  assert.equal(await store.refresh(token,ip),null)
  assert.equal(store.identify(token),null)
  assert.equal(closed,1)
  data=fixture()
  const again=await login()
  data.user.blocked=1
  assert.equal(await store.refresh(again,ip),null)
  data=fixture()
  const next=await login()
  unavailable=true
  await assert.rejects(store.refresh(next,ip),{code:503})
  assert.ok(store.suspended(next))
  assert.equal(store.identify(next),null)
  await assert.rejects(store.refresh(next,ip),{code:503})
  assert.equal(closed,3)
  unavailable=false
  assert.equal(store.identify(next),null)
  assert.equal((await store.refresh(next,ip))?.id,'gui:7')
  assert.ok(!store.suspended(next))
  assert.equal(closed,3)
})

test('a concurrent request burst shares one check per session without caching a completed decision',async()=>{
  const data=fixture()
  let checks=0
  const gate=Promise.withResolvers<void>()
  const store=identityStore(async(_,attempt)=>{
    if(!attempt) {checks++;await gate.promise}
    return data
  })
  const token=await store.login(ip,'example',password)
  const other=await store.login(ip,'example',password)
  const burst=Array.from({length:32},()=>store.refresh(token,ip))
  const separate=store.refresh(other,ip)
  assert.equal(await store.refresh(token,'192.0.2.12'),null)
  assert.equal(await store.refresh(token,ip,undefined,true),null)
  assert.equal(checks,2)
  store.logout(other)
  gate.resolve()
  assert.equal(await separate,null)
  assert.ok((await Promise.all(burst)).every(actor=>actor?.id==='gui:7'))
  data.user.blocked=1
  assert.equal(await store.refresh(token,ip),null)
  assert.equal(checks,3)
  data.user.blocked=0
  assert.equal(await store.refresh(token,ip),null)
})

test('a failed verification denies the whole burst, retains deadlines and rechecks changes before resuming',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const data=fixture()
  data.user.logout_after_inactivity=1
  let down=false,checks=0
  const store=identityStore(async()=>{
    if(down) {checks++;throw Error('Queue limit reached.')}
    return data
  })
  const token=await store.login(ip,'example',password)
  const web=await store.webLogin(ip,'example',password,'test')
  const seen:boolean[]=[]
  store.watch(()=>seen.push(store.suspended(token)))
  down=true
  t.mock.timers.tick(45000)
  const failures=await Promise.allSettled(Array.from({length:32},()=>store.refresh(token,ip)))
  assert.ok(failures.every(r=>r.status==='rejected' && r.reason.code===503))
  assert.equal(checks,1)
  assert.deepEqual(seen,[true])
  assert.equal(store.activity(token,ip),false)
  assert.equal(store.idleMs(token),15000)
  await assert.rejects(store.refresh(web,ip,undefined,true),{code:503})
  assert.equal(store.identify(web,true),null)
  down=false
  data.user.number='99%'
  assert.equal(await store.refresh(web,ip,undefined,true),null)
  assert.equal(store.suspended(web),false)
  data.user.number='50%'
  assert.equal(await store.refresh(web,ip,undefined,true),null)
  t.mock.timers.tick(15000)
  assert.equal(await store.refresh(token,ip),null)
  assert.equal(store.suspended(token),false)
})

test('a concurrent proxy check cannot replace the trusted subject or revive a revoked session',async()=>{
  const data=fixture()
  const sso={provider:'remote',subject:'example'} as const
  const gate=Promise.withResolvers<void>()
  const store=identityStore(async()=>data,async(_,client)=>{
    if(!client) await gate.promise
    return data
  })
  const token=await store.signInExternal(ip,sso)
  const pending=store.refresh(token,ip,sso)
  assert.equal(await store.refresh(token,ip,{...sso,subject:'other'}),null)
  gate.resolve()
  assert.equal(await pending,null)
  assert.equal(store.identify(token),null)
})

test('native API sessions are password-only, IP-bound, separate from UI and revoked on profile changes',async()=>{
  const data=fixture()
  data.user.number=null
  data.groups=[]
  data.bindings=[]
  const store=identityStore(async name=>name==='example'?data:null)
  const login=()=>store.webLogin(ip,'example',password,'client')
  const browser=await store.login(ip,'example',password)
  const api=await login()
  assert.equal(store.identify(api),null)
  assert.equal(await store.refresh(api,ip),null)
  assert.equal(await store.refresh(browser,ip,undefined,true),null)
  assert.equal(await store.refresh(api,'192.0.2.12',undefined,true),null)
  const user=await store.refresh(api,ip,undefined,true)
  assert.ok(user && !user.grants.includes('webApi') && !user.grants.includes('export'))
  assert.ok(webAllowed(user,'getVoipCalls'))
  assert.ok(webAllowed(user,'getPCAP'))
  assert.equal(webAllowed(user,'getVoiceRecording'),false)
  data.user.can_cdr=0
  assert.equal(await store.refresh(api,ip,undefined,true),null)
  assert.equal(store.identify(api,true),null)
  data.user.can_cdr=1
  await assert.rejects(store.webLogin(ip,'example','wrong','client'),{code:401})
  await assert.rejects(store.webLogin('198.51.100.1','example',password,'client'),{code:401})
  for (const key of ['hasOtp','blocked','req_2fa','is_ms_sign_default']) {
    const original=data.user[key]!
    data.user[key]=1
    await assert.rejects(login(),{code:401})
    data.user[key]=original
  }
})

test('native API permissions follow the effective GUI profile without inheriting local grants',()=>{
  const data=fixture()
  assert.equal(webAllowed(nativeSession(data,ip,password)!.identity,'getVoipCalls'),false)
  data.groups=[]
  data.bindings=[]
  data.user.number=null
  const actor=()=>nativeSession(data,ip,password)!.identity
  assert.ok(webAllowed(actor(),'listCdrIds'))
  assert.ok(webAllowed(actor(),'listActiveCalls'))
  assert.ok(webAllowed(actor(),'getAudioGraph','P'))
  assert.ok(webAllowed(actor(),'sip'))
  for (const task of ['getShareURL','reportSummary','getDashboardPanel','handleActiveCall'] as const)
    assert.equal(webAllowed(actor(),task),false)
  data.user.can_activecalls=0
  data.user.can_download_audio=1
  data.user.can_play_audio=0
  data.user.anon_pcap_download=1
  assert.equal(webAllowed(actor(),'listActiveCalls'),false)
  assert.equal(webAllowed(actor(),'getAudioGraph','P'),false)
  assert.ok(webAllowed(actor(),'getVoiceRecording'))
  assert.equal(webAllowed(actor(),'getPCAP'),false)
  assert.equal(webAllowed(actor(),'sip'),false)
  assert.ok(webAllowed(actor(),'getFaxContent'))
  data.user.can_show_fax=0
  assert.equal(webAllowed(actor(),'getFaxContent'),false)
  data.user.no_rtp=1
  assert.equal(webAllowed(actor(),'getVoipCalls'),false)
  data.user.simple_cdr=1
  assert.equal(webAllowed(actor(),'listCdrIds'),false)
  assert.equal(webAllowed(actor(),'getVoiceRecording'),false)
})


test('GUI usernames follow the native column',()=>{
  const name='Оператор 1+'+'x'.repeat(60)
  assert.ok(nativeUsername.safeParse(name).success)
  const data=fixture()
  data.user.username=name
  assert.equal(nativeSession(data,ip,password)?.identity.name,name)
  for(const name of ['',' user','bad\nname','\u0000','x'.repeat(257)]) assert.ok(!nativeUsername.safeParse(name).success)
})

// GUI 2026.9.2: users.secret is the Base32 key XOR-ed with the stored login name.
const otpStored=(key:string,name:string)=>Buffer.from([...Buffer.from(key)].map((byte,i)=>byte^Buffer.from(name)[i%Buffer.byteLength(name)]!))
test('the GUI 2FA key is recovered with the login name and yields RFC 6238 SHA-1 codes for the current step only',()=>{
  // RFC 6238 appendix B, ASCII key 12345678901234567890, truncated to six digits.
  const rfc=Buffer.from('12345678901234567890')
  assert.deepEqual([59,1111111109,1234567890,2000000000].map(at=>nativeOtpCode(rfc,at*1000)),['287082','081804','005924','279037'])
  assert.notEqual(nativeOtpCode(rfc,59000),nativeOtpCode(rfc,60000))
  assert.equal(nativeOtpCode(rfc,30000),nativeOtpCode(rfc,59999))
  // The same key as Base32, stored for two different login names.
  const base32='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  for(const name of ['example','operator','a','long.login.name@example.org.with.more.than.32.bytes']) {
    const stored=otpStored(base32,name)
    assert.notEqual(stored.toString('latin1'),base32)
    assert.deepEqual(nativeOtpKey(stored,name),rfc)
    // After a rename the stock form leaves a value that no longer decodes. Never guess.
    assert.equal(nativeOtpKey(stored,'x'+name),null)
  }
  for(const broken of [Buffer.alloc(0),Buffer.from('short'),otpStored(base32.toLowerCase(),'example'),otpStored(base32.slice(0,15),'example'),
    otpStored('GEZDGNBVGY3TQOJ1','example'),otpStored(base32+'&amp;','example')]) assert.equal(nativeOtpKey(broken,'example'),null)
  assert.equal(nativeOtpKey(otpStored(base32,'example'),''),null)
  assert.equal(nativeOtpKey(otpStored('JBSWY3DPEHPK3PXP','example'),'example')?.toString('hex'),'48656c6c6f21deadbeef')
})

test('a password alone never opens a session for a profile with a 2FA key, required 2FA without a key stays closed',()=>{
  const data=fixture()
  data.user.hasOtp='1'
  // Refresh and eligibility checks carry no password.
  assert.equal(nativeSession(data,ip)?.identity.id,'gui:7')
  assert.equal(nativeSession(data,ip,password),null)
  assert.equal(mayRenewPassword(data,ip,password),false)
  assert.equal(nativeSession({...data,otp:'rejected'},ip),null)
  const verified={...data,otp:'verified'} as NativeAccount
  assert.equal(nativeSession(verified,ip,password)?.identity.id,'gui:7')
  assert.equal(nativeSession(verified,ip,'wrong'),null)
  // The mark belongs to one sign-in. A later refresh must see the same version.
  assert.equal(nativeSession(verified,ip,password)?.version,nativeSession(data,ip)?.version)
  data.user.req_2fa=1
  assert.equal(nativeSession({...data,otp:'verified'},ip,password)?.identity.id,'gui:7')
  data.user.hasOtp=0
  assert.equal(nativeSession(data,ip),null)
  assert.equal(nativeSession({...data,otp:'verified'},ip,password),null)
  data.user.req_2fa=0
  data.user.hasOtp=2
  assert.equal(nativeSession({...data,otp:'verified'},ip,password),null)
  // An external sign-in has no code step.
  for(const [hasOtp,req_2fa] of [['1',0],[0,1],[1,1]] as const)
    assert.equal(externalSession({...data,user:{...data.user,hasOtp,req_2fa}},ip),null)
  assert.equal(externalSession({...data,user:{...data.user,hasOtp:0,req_2fa:0}},ip)?.identity.id,'gui:7')
})

test('sign-in asks for the 2FA code after the password, limits wrong codes like wrong passwords and keeps the session on refresh',async()=>{
  const data=fixture()
  data.user.hasOtp='1'
  const seen:(string|undefined)[]=[]
  const store=identityStore(async(_name,attempt)=>{
    if(!attempt) return data
    seen.push(attempt.otp)
    if(attempt.password!==password) return null
    return {...data,otp:attempt.otp==='123456'?'verified':'rejected'}
  })
  const login=(otp?:string,pass=password)=>store.login(ip,'example',pass,{agent:'Test',token:'',otp})
  await assert.rejects(login(),{code:422})
  await assert.rejects(login('000000'),{code:422})
  await assert.rejects(login('123456','wrong'),{code:401})
  const token=await login('123456')
  assert.deepEqual(seen,[undefined,'000000','123456','123456'])
  assert.equal((await store.refresh(token,ip))?.id,'gui:7')
  // API credentials have no code step.
  await assert.rejects(store.webLogin(ip,'example',password,'client'),{code:401})
  // Renewal of an expired password on the sign-in form needs the code as well.
  await assert.rejects(store.renew(ip,'example',password,password+'-next','Test'),{code:422})
  await assert.rejects(store.renew(ip,'example',password,password+'-next','Test','000000'),{code:422})
  // Six failures above and two more reach the common limit of eight a minute.
  for(let i=0;i<2;i++) await assert.rejects(login('111111'),{code:422})
  await assert.rejects(login('123456'),{code:429})
})

test('the 2FA code is checked in the database only after the password, a wrong code is recorded and never counted',async()=>{
  const name='example', base32='GEZDGNBVGY3TQOJQ'
  const user={...fixture().user,hasOtp:'1',max_bad_login_attempt:2}
  const fields=(source:string,cols:string,actions:string)=>cols.split(',').map(col=>({source,col,actions}))
  const rights=[
    ...fields('users','blocked,blocked_reason','update'),
    ...fields('users_history','user_id,time,type,addr,user_agent,bad_login_reason,reason','select,insert'),
    ...fields('users_history','repeat_counter','select,update'),
  ]
  let stored:string|null=otpStored(base32,name).toString('hex').toUpperCase()
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!
      if(q.sql.includes('hex(secret)')) {
        // The alias must not be a MySQL reserved word such as STORED.
        assert.match(q.sql,/^select hex\(secret\) as encoded from users where id=\?$/)
        return {rows:[{encoded:stored}]}
      }
      if(q.sql.includes('from users where')) return {rows:[user]}
      if(q.sql.includes('join information_schema.tables t')) return {rows:rights}
      if(q.sql.includes('from information_schema.columns')) return {rows:[{source:'users',col:'blocked'}]}
      if(q.sql.startsWith('select repeat_counter')) return {rows:[]}
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  const key=nativeOtpKey(otpStored(base32,name),name)!
  const read=async(pass:string,otp?:string,relogin=false)=>{
    queries.length=0
    const account=await readNativeAccount(db,name,{ip,password:pass,agent:'Test',relogin,otp})
    return {account,secret:queries.filter(q=>q.sql.includes('hex(secret)')).length,
      history:queries.filter(q=>q.sql.startsWith('insert into users_history')).map(q=>q.parameters.slice(1)),
      blocks:queries.filter(q=>q.sql.startsWith('update users')).length}
  }
  try {
    // A wrong password never reaches the key, whatever code comes with it.
    let result=await read('wrong',nativeOtpCode(key))
    assert.deepEqual([result.account,result.secret,result.history],[null,0,[['bad_login',ip,'Test','bad_password']]])
    for(const code of [undefined,'','12345','1234567','abcdef']) {
      result=await read(password,code)
      assert.deepEqual([result.account?.otp,result.secret,result.history],['rejected',0,[['bad_login',ip,'Test','bad_2facode']]],String(code))
      assert.equal(nativeSession(result.account,ip,password),null)
    }
    // Neighbouring steps are refused like in the stock GUI.
    for(const shift of [-30000,30000,-60000]) {
      result=await read(password,nativeOtpCode(key,Date.now()+shift))
      assert.deepEqual([result.account?.otp,result.secret],['rejected',1])
    }
    result=await read(password,'000000',true)
    assert.deepEqual(result.history,[['bad_relogin',ip,'Test','bad_2facode']])
    // More wrong codes than the limit of two wrong passwords: no block.
    assert.equal(result.blocks,0)
    assert.ok(!queries.some(q=>q.sql.startsWith('select repeat_counter')))
    const current=nativeOtpCode(key)
    result=await read(password,current.slice(0,3)+' '+current.slice(3))
    assert.deepEqual([result.account?.otp,result.history],['verified',[['login',ip,'Test','none']]])
    assert.equal(nativeSession(result.account,ip,password)?.identity.id,'gui:7')
    // The same code again within its step, as observed in the stock GUI.
    assert.equal((await read(password,current)).account?.otp,'verified')
    // A value damaged by a stock rename, a removed key and a missing row all fail closed.
    for(const value of [otpStored(base32,name+'3').toString('hex'),'',null]) {
      stored=value
      assert.equal((await read(password,current)).account?.otp,'rejected')
    }
    assert.ok(queries.every(q=>!q.parameters.includes(password) && !q.parameters.includes(current)))
    // A refresh reads the profile without a code and without the key.
    queries.length=0
    assert.equal((await readNativeAccount(db,name))?.otp,undefined)
    assert.ok(!queries.some(q=>q.sql.includes('hex(secret)')))
  } finally { await db.destroy() }
})

test('a new 2FA key is stored exactly as the stock GUI stores it, for a printable ASCII login only',()=>{
  const base32='GEZDGNBVGY3TQOJQ'
  for(const name of ['example','otp-admin','A2','name with space','x'.repeat(40)]) {
    const stored=nativeOtpStored(base32,name)!
    assert.deepEqual(stored,otpStored(base32,name),name)
    assert.equal(nativeOtpText(stored,name),base32)
    assert.deepEqual(nativeOtpKey(stored,name),Buffer.from('1234567890'))
  }
  // Equal characters give a zero byte, as they do in the stock GUI.
  assert.equal(nativeOtpStored('AAAAAAAAAAAAAAAA','A')!.toString('hex'),'00'.repeat(16))
  for(const name of ['','имя','tab\tname','jos\u00e9']) assert.equal(nativeOtpStored(base32,name),null,name)
  for(const key of ['','GEZDGNBVGY3TQOJ','gezdgnbvgy3tqojq','GEZDGNBVGY3TQOJ1','GEZDGNBVGY3TQOJQ=']) assert.equal(nativeOtpStored(key,'example'),null,key)
  const now=nativeOtpCode(Buffer.from('1234567890'))
  assert.ok(nativeOtpMatches(base32,now))
  assert.ok(nativeOtpMatches(base32,now.slice(0,3)+' '+now.slice(3)))
  for(const code of [undefined,'','12345',nativeOtpCode(Buffer.from('1234567890'),Date.now()-30000),nativeOtpCode(Buffer.from('1234567891'))])
    if(code!==now) assert.equal(nativeOtpMatches(base32,code),false,String(code))
  assert.equal(nativeOtpMatches('short',now),false)
})

test('required 2FA without a key is set up during sign-in: no session before the key is stored',async()=>{
  const name='example', base32='GEZDGNBVGY3TQOJQ'
  const user={...fixture().user,req_2fa:1,hasOtp:'0'}
  const fields=(source:string,cols:string)=>cols.split(',').map(col=>({source,col}))
  let grants=[...fields('users','password,password_expired,secret'),
    ...fields('users_history','user_id,time,type,addr,user_agent,bad_login_reason,repeat_counter'),
    ...fields('users_settings','a,b,c,d,e')]
  const queries:{sql:string,parameters:readonly unknown[]}[]=[]
  let commits=0
  const driver=new DummyDriver()
  driver.commitTransaction=async()=>{commits++}
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const q=queries.at(-1)!
      if(q.sql.includes('from users where')) return {rows:[{...user}]}
      if(q.sql.includes('from information_schema.columns c join')) return {rows:grants}
      if(q.sql.startsWith('update users set secret')) return {rows:[],numAffectedRows:BigInt(1)}
      return {rows:[]}
    }}],
    log:e=>{queries.push(e.query)},
  })
  const read=async(pass:string,setup?:{key:string,code:string},renewal=false)=>{
    queries.length=0
    const account=await readNativeAccount(db,name,{ip,password:pass,agent:'Test',setup,renewal})
    return {account,
      key:queries.filter(q=>q.sql.startsWith('update users set secret')).map(q=>q.parameters),
      history:queries.filter(q=>q.sql.startsWith('insert into users_history')).map(q=>
        q.sql.includes("'secret2fa_change'") ? ['secret2fa_change',q.parameters.join()] : [q.parameters[1],q.parameters.at(-1)])}
  }
  const code=()=>nativeOtpCode(Buffer.from('1234567890'))
  try {
    // A refresh or any password-only check never opens a session for such a profile.
    assert.equal(nativeSession(await readNativeAccount(db,name),ip),null)
    let result=await read('wrong',{key:base32,code:code()})
    assert.deepEqual([result.account,result.key],[null,[]])
    // Right password, no key yet: the form is told to show the setup step. Nothing is written.
    result=await read(password)
    assert.deepEqual([result.account?.otp,result.key,result.history],['setup',[],[]])
    assert.equal(nativeSession(result.account,ip,password),null)
    // A wrong code or a malformed key stores nothing.
    for(const setup of [{key:base32,code:'000000'},{key:base32.toLowerCase(),code:code()},{key:base32+'AAAA',code:code()}]) {
      result=await read(password,setup)
      assert.deepEqual([result.account?.otp,result.key,result.history],['rejected',[],[['bad_login','bad_2facode']]],JSON.stringify(setup))
    }
    // The password renewal form cannot be used to skip the setup.
    assert.equal((await read(password,{key:base32,code:code()},true)).account,null)
    result=await read(password,{key:base32,code:code()})
    assert.equal(result.account?.otp,'verified')
    assert.deepEqual(result.key,[[otpStored(base32,name).toString('hex'),7]])
    assert.deepEqual(result.history,[['secret2fa_change','7,'+ip+',Test'],['login','none']])
    assert.equal(result.account?.user.hasOtp,'1')
    assert.equal(nativeSession(result.account,ip,password)?.identity.id,'gui:7')
    assert.ok(queries.every(q=>!q.parameters.includes(base32) && !q.parameters.includes(password)))
    // Without the right to store a key the profile stays closed, as before.
    grants=grants.filter(row=>row.col!=='secret')
    result=await read(password,{key:base32,code:code()})
    assert.deepEqual([result.account,result.key],[null,[]])
  } finally { await db.destroy() }
  assert.ok(commits>0)
})

test('the sign-in form gets a separate answer for the 2FA setup step and it is not a failed attempt',async()=>{
  const data=fixture()
  Object.assign(data.user,{req_2fa:1,hasOtp:1})
  const store=identityStore(async(_name,attempt)=>{
    if(!attempt) return data
    if(attempt.password!==password) return null
    if(!attempt.setup) return {...data,otp:'setup'}
    return {...data,otp:attempt.setup.code==='123456'?'verified':'rejected'}
  })
  const login=(setup?:{key:string,code:string})=>store.login(ip,'example',password,{agent:'Test',token:'',setup})
  // Ten prompts do not exhaust the limit of eight failures a minute.
  for(let i=0;i<10;i++) await assert.rejects(login(),{code:426})
  await assert.rejects(login({key:'GEZDGNBVGY3TQOJQ',code:'000000'}),{code:422})
  const token=await login({key:'GEZDGNBVGY3TQOJQ',code:'123456'})
  const identity=await store.refresh(token,ip)
  assert.equal(identity?.id,'gui:7')
})

test('login limits count failures by client and username independently of successful logins', async()=>{
  const data=fixture()
  const store=identityStore(async name=>name==='example'?data:null)
  for(let i=0;i<7;i++) await assert.rejects(store.login(ip,'unknown','bad'),{code:401})
  assert.ok(await store.login(ip,'example',password))
  await assert.rejects(store.login(ip,'unknown','bad'),{code:401})
  await assert.rejects(store.login(ip,'example',password),{code:429})
  await assert.rejects(store.login('192.0.2.3','UNKNOWN','bad'),{code:429})
})
