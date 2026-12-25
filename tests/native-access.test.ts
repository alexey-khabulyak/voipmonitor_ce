import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { reasonFits, captureMask, toggleCapture, nativeGrantKeys, nativeGrantSections, nativeChange, emptyRestrictions, type NativeEntry } from '../shared/nativeAccess.ts'
import { adminFlag, displayName, nativeDirectory, nativeEntries, nativePasswordValid, nativeAdministrator } from '../server/utils/native-access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { ServerIdentity } from '../server/utils/unrestricted.ts'

const account = {auditMode:0,captureRules:0,kind:'user',name:'sample',enabled:true,revision:'a'.repeat(64),email:null,
  password:'example-Test42!',group:null,grants:['can_register']}

test('the official user form can store group zero for a personal profile',()=>{
  const [entry]=nativeEntries([{id:1,id_group:0,hasOtp:0}],true,new Set())
  assert.equal(entry?.group,null)
})

test('all 44 stock checkboxes have a section and capture rules use a separate mask',()=>{
  assert.equal(nativeGrantKeys.length,44)
  assert.deepEqual(Object.values(nativeGrantSections).flat().sort(),[...nativeGrantKeys].sort())
  for(let i=0;i<256;i++) assert.equal(captureMask.safeParse(i).success,i===1 || (i<=30 && !(i%2)))
  assert.equal(toggleCapture(1,4),26)
  assert.equal(toggleCapture(26,4),1)
  assert.equal(toggleCapture(10,2),8)
  const [partial,unknown]=nativeEntries([{id:1,can_capture_rules:10},{id:2,can_capture_rules:32}],false,new Set())
  assert.equal(partial?.captureRules,10)
  assert.equal(unknown?.protected,true)
  assert.ok(!nativeChange.safeParse({...account,grants:[],group:1,captureRules:4}).success)
  assert.ok(nativeChange.safeParse({...account,grants:nativeGrantKeys,captureRules:16}).success)
})

test('audit modes are distinct from permissions and only a primary group can override a member',()=>{
  for(const mode of [0,1,2]){
    const [row]=nativeEntries([{id:1,can_audit:mode}],false,new Set())
    assert.equal(row?.auditMode,mode)
    assert.equal(row?.protected,false)
    assert.deepEqual(row?.grants,[])
    assert.ok(nativeChange.safeParse({...account,auditMode:mode}).success)
  }
  for(const mode of [3,-1,'1',true,undefined]) assert.ok(!nativeChange.safeParse({...account,auditMode:mode}).success)
  assert.ok(nativeEntries([{id:1,can_audit:3}],true,new Set())[0]?.protected)
  assert.ok(!nativeChange.safeParse({...account,grants:['can_audit']}).success)
  assert.ok(!nativeChange.safeParse({...account,group:1,grants:[],auditMode:2}).success)
})

test('native directory accepts explicit stock fields only and group members cannot override grants',()=>{
  const valid=(data:unknown)=>nativeChange.safeParse(data).success
  assert.ok(valid(account))
  assert.ok(valid({...account,id:1,password:undefined}))
  assert.ok(valid({...account,group:1,grants:[]}))
  for (const fields of [
    {id:0},{password:undefined},{password:'short'},{revision:''},{is_admin:1},{req_2fa:0},
    {grants:['can_register','can_register']},{grants:['can_unknown']},{group:1},{group:-1},
  ]) assert.equal(valid({...account,...fields}),false)
  const group={auditMode:0,captureRules:0,kind:'group',name:'Support',revision:account.revision,enabled:false,grants:[]}
  assert.ok(valid(group))
  assert.equal(valid({...group,password:account.password}),false)
})

test('native projections exclude private fields and protect complex memberships and sign-in modes',()=>{
  const user={username:'test',id:1,is_admin:0,blocked:1,can_register:1,password:'private',req_2fa:0,hasOtp:'0'}
  const [row]=nativeEntries([user],true,new Set())
  assert.deepEqual(row,{login:{},name:'test',id:1,auditMode:0,captureRules:0,administrator:false,enabled:false,grants:['can_register'],
    email:null,group:null,protected:false})
  // users.name is the stock "Name" field. Groups keep their name as the title.
  assert.deepEqual(nativeEntries([{...user,name:'Test Person'},{...user,id:2,name:null}],true,new Set()).map(r=>[r.name,r.fullName]),[['test','Test Person'],['test','']])
  assert.equal(nativeEntries([{id:7,name:'Support'}],false,new Set())[0]?.fullName,undefined)
  // A personal administrator is an ordinary editable row. A flag behind a group or an unknown value is not.
  const chief=nativeEntries([{...user,is_admin:1}],true,new Set())[0]
  assert.deepEqual([chief?.administrator,chief?.protected],[true,false])
  for (const fields of [{is_admin:1,id_group:3},{is_admin:2},{hasOtp:2},{hasOtp:undefined},{is_shib_default:1},{ms_sign_emails:'test@example.org'}]) {
    assert.ok(nativeEntries([{...user,...fields}],true,new Set())[0]?.protected,JSON.stringify(fields))
  }
  // Required 2FA and a stored key are part of the stock user form.
  for (const fields of [{req_2fa:1},{hasOtp:1},{hasOtp:'1'},{req_2fa:1,hasOtp:1}])
    assert.equal(nativeEntries([{...user,...fields}],true,new Set())[0]?.protected,false,JSON.stringify(fields))
  assert.ok(nativeEntries([user],true,new Set([1]))[0]?.protected)
  assert.ok(nativeEntries([{id:7,name:'Support'}],false,new Set([7]))[0]?.protected)
  assert.ok(nativeEntries([{id:7,name:'Support',is_admin:1}],false,new Set())[0]?.protected)
})

test('login settings accept only the four stock fields and never override the primary group',()=>{
  const maximum={max_bad_login_attempt:100,password_expiration_days:365,relogin_after_inactivity:65535,logout_after_inactivity:65535}
  const group={kind:'group',name:'Support',revision:account.revision,enabled:true,grants:[],captureRules:0,auditMode:0}
  for(const entry of [account,group]){
    const valid=(login:unknown)=>nativeChange.safeParse({...entry,login}).success
    assert.ok(valid(maximum))
    assert.ok(!valid({can_cdr:1}))
    assert.ok(!valid({is_admin:1}))
    for(const [key,n] of Object.entries(maximum)){
      for(const value of [null,1,n]) assert.ok(valid({[key]:value}))
      for(const value of [0,n+1,-1,1.1,'1',true]) assert.ok(!valid({[key]:value}))
    }
  }
  assert.ok(!nativeChange.safeParse({...account,grants:[],group:1,login:maximum}).success)
  assert.ok(!nativeChange.safeParse({...account,grants:[],group:1,login:{max_bad_login_attempt:null}}).success)
})

test('CDR restriction drafts use stock lists, preserve separators and reject inherited overrides',()=>{
  const restrictions={ips:'192.0.2.7\n198.51.100.0/24',numbers:'50%,600',domains:'pbx.example.org',vlans:'-1, 0\r\n4094',proxy:true,combine:'any'}
  assert.deepEqual(nativeChange.parse({...account,restrictions}).restrictions,restrictions)
  for(const fields of [{ips:''},{numbers:'*123#'},{combine:'all'},{proxy:false},{domains:'a.example\r\nb.example'},{vlans:''},{vlans:'0'}]){
    assert.ok(nativeChange.safeParse({...account,restrictions:fields}).success)
    assert.ok(!nativeChange.safeParse({...account,group:1,grants:[],restrictions:fields}).success)
  }
  for(const key of ['numbers','vlans']) assert.ok(nativeChange.safeParse({...account,restrictions:{[key]:Array(21).fill('1').join(',')}}).success)
  // Observed in the stock GUI 2026.9.2: new lines, commas, spaces and semicolons separate items, empty items are ignored,
  // a lone % shows every call, _ is one character, a domain may be a mask.
  for(const fields of [{numbers:'%%'},{numbers:'%'},{numbers:'100;200 300, 400\n\n500\n'},{numbers:'10_1'},{numbers:'8~1%'},{numbers:' 100 '},
    {domains:'anonymous%'},{domains:'a.example;b.example c.example'},{ips:'192.0.2.7;198.51.100.0/24 203.0.113.1'}])
    assert.ok(nativeChange.safeParse({...account,restrictions:fields}).success,JSON.stringify(fields))
  // A tab and a pipe are not separators there. Such a value matches nothing in the original and is refused here.
  for(const fields of [{numbers:'100\t200'},{numbers:'100|200'},{numbers:'!1'},{numbers:',;'},{domains:'%'},{domains:'_%'},{domains:'a b!'},{ips:'192.0.2.7\t192.0.2.8'}])
    assert.ok(!nativeChange.safeParse({...account,restrictions:fields}).success,JSON.stringify(fields))
  for(const fields of [{ips:' '},{domains:'*.example'},{proxy:'0'},{combine:'OR'},
    ...[' ', '12,,34','-2','4095','12-34','012','1.0','1e2','12;34'].map(vlans=>({vlans})),
    {sensors:'1'},{numberMask:'hidden'},{numbers:Array(520).fill('1').join(',')}]){
    assert.ok(!nativeChange.safeParse({...account,restrictions:fields}).success)
  }
  const row={id:1,ip:restrictions.ips,number:restrictions.numbers,domain:restrictions.domains,
    ip_with_proxy:'1',ip_number_domain_or:1,vlan:restrictions.vlans}
  assert.deepEqual(nativeEntries([row],false,new Set())[0]?.restrictions,restrictions)
  assert.equal(nativeEntries([{...row,number:'!1'}],true,new Set())[0]?.restrictions,null)
  assert.equal(nativeEntries([{id:1}],true,new Set())[0]?.restrictions,undefined)
})

test('only an empty string clears a stock list, invalid whitespace never clears or changes a rule',()=>{
  for(const [key,item] of Object.entries({ips:'192.0.2.1',numbers:'123',domains:'example.org',vlans:'15'})) {
    const change=(value:string)=>nativeChange.safeParse({...account,restrictions:{[key]:value}})
    assert.ok(change('').success)
    for (const value of ['\t',' \t\r\n;',item+'\t','\t'+item,',\t,'+item]) assert.ok(!change(value).success,key)
  }
})

test('sign-in IP editing validates the whole list and preserves stock separators',()=>{
  const group={kind:'group',name:'Support',revision:account.revision,enabled:true,grants:[],captureRules:0,auditMode:0}
  const address='192.0.2.9'
  for(const entry of [account,group]){
    for(const loginIps of ['',address,address+'\r\n203.0.113.0/24',address+', 198.51.100.1',Array(21).fill(address).join('\n'),Array(102).fill(address).join(','),
      // The stock GUI also splits on spaces and semicolons and ignores empty items.
      address+' 198.51.100.1;203.0.113.0/24',address+',',' '+address+' ']){
      assert.equal(nativeChange.parse({...entry,loginIps}).loginIps,loginIps)
    }
    for(const loginIps of [null,' ',',;','\t','\t'+address,address+'\t',address+'\t198.51.100.1','192.0.2.0/33','::1','192.0.2.256',address+'\n!bad',Array(103).fill(address).join(',')]){
      assert.ok(!nativeChange.safeParse({...entry,loginIps}).success)
    }
  }
  for(const loginIps of ['',address]) assert.ok(!nativeChange.safeParse({...account,grants:[],group:1,loginIps}).success)
  assert.equal(nativeEntries([{id:7,enable_login_ip:address}],true,new Set())[0]?.loginIps,address)
  assert.equal(nativeEntries([{id:2,enable_login_ip:null}],false,new Set())[0]?.loginIps,'')
  assert.equal(nativeEntries([{id:3}],true,new Set())[0]?.loginIps,undefined)
})

test('login projection keeps hidden fields absent and displays zero and NULL as empty',()=>{
  const row={id:1,hasOtp:0,max_bad_login_attempt:0,password_expiration_days:null,relogin_after_inactivity:3,logout_after_inactivity:70000}
  for(const users of [true,false]){
    assert.deepEqual(nativeEntries([row],users,new Set())[0]?.login,
      {max_bad_login_attempt:null,password_expiration_days:null,relogin_after_inactivity:3})
  }
})

test('blocked reasons are independent of enabled status and forced renewal remains personal',()=>{
  const inherited={...account,group:1,grants:[]}
  const group={kind:'group',name:'Support',revision:account.revision,enabled:false,grants:[],captureRules:0,auditMode:0}
  for(const entry of [account,inherited,group]){
    for(const text of ['','First line\nSecond line','a'.repeat(1024)])
      assert.ok(nativeChange.safeParse({...entry,blockedReason:text}).success)
    for(const text of [null,'a'.repeat(1025),'\0','\ud800'])
      assert.ok(!nativeChange.safeParse({...entry,blockedReason:text}).success)
  }
  assert.ok(reasonFits('Support',true))
  assert.ok(reasonFits('Поддержка',false))
  assert.ok(!reasonFits('Поддержка',true))
  assert.ok(nativeChange.safeParse({...inherited,passwordExpired:true}).success)
  assert.ok(!nativeChange.safeParse({...group,passwordExpired:true}).success)
  assert.ok(!nativeChange.safeParse({...account,passwordExpired:1}).success)
  const record={id:1,password_expired:1,blocked_reason:'Test',hide_change_password:0}
  const [user]=nativeEntries([record],true,new Set())
  assert.equal(user?.passwordExpired,true)
  assert.equal(user?.blockedReason,'Test')
  assert.equal(user?.hideChangePassword,false)
  assert.equal(nativeEntries([record],false,new Set())[0]?.passwordExpired,undefined)
})

test('password composition observes every configured native minimum',()=>{
  const rules=[{password_min_length:12,password_min_numbers:2,password_min_large_letters:1,
    password_min_small_letters:2,password_min_other_chars:1}]
  assert.ok(nativePasswordValid(account.password,rules))
  for(const password of ['aaAA22!','Long-example1','long-example12','LONG-EXAMPLE12','Longexample12'])
    assert.equal(nativePasswordValid(password,rules),false)
})

test('native directory requires a direct unrestricted native administrator',()=>{
  const actor:ServerIdentity={id:'gui:1',name:'admin',provider:'voipmonitor',pending:false,grants:['users','groups']}
  assert.ok(nativeAdministrator(actor))
  assert.ok(!nativeAdministrator({...actor,provider:undefined}))
  assert.ok(!nativeAdministrator({...actor,restricted:true}))
  assert.ok(!nativeAdministrator({...actor,grants:['users']}))
  assert.ok(!nativeAdministrator({...actor,pending:true}))
  for(const method of ['GET','PUT']){
    assert.deepEqual(apiRights('/api/native-access',method,{}),['users','groups'])
    assert.equal(apiRights('/api/native-access',method,{},true),null)
    assert.equal(apiRights('/api/native-access',method,{},false,true),null)
  }
  assert.equal(apiRights('/api/native-access','DELETE',{}),null)
})

test('directory refuses writes before taking locks when MySQL exposes no write privileges',async()=>{
  const statements:string[]=[]
  const db=new Kysely<Schema>({
    dialect:{
      createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler(),
    },
    log:e=>{statements.push(e.query.sql)},
  })
  const actor:ServerIdentity={id:'gui:1',name:'admin',provider:'voipmonitor',pending:false,grants:['users','groups']}
  try {
    for(const id of [undefined,42]){
      const input=nativeChange.parse({...account,id})
      await assert.rejects(nativeDirectory(db,actor,'192.0.2.1',input),{statusCode:403})
    }
    assert.equal(statements.length,2)
    assert.ok(statements.every(query=>query.includes('information_schema.columns') && !query.includes('for update')))
  } finally { await db.destroy() }
})

test('only an unrestricted personal profile can be saved as administrator, groups never',()=>{
  const admin=nativeChange.parse({...account,administrator:true})
  const plain=nativeChange.parse(account)
  assert.equal(nativeChange.safeParse({...account,administrator:true,group:3,grants:[]}).success,false)
  const team={auditMode:0,captureRules:0,kind:'group',name:'team',enabled:true,revision:'a'.repeat(64),grants:[]}
  assert.equal(nativeChange.safeParse({...team,administrator:true}).success,false)
  const status=(run:()=>unknown)=>{ try { return run() } catch(e) { return (e as {statusCode:number}).statusCode } }
  // New profiles: the flag is always written, MySQL defaults is_admin to 1.
  assert.equal(adminFlag(plain,undefined,true),0)
  assert.equal(adminFlag(admin,undefined,true),1)
  assert.equal(status(()=>adminFlag(admin,undefined,false)),403)
  assert.equal(adminFlag(nativeChange.parse(team),undefined,true),0)
  // Existing profiles: the column is touched only by a promotion or a demotion.
  const target:NativeEntry={login:{},id:7,name:'sample',group:null,email:null,enabled:true,auditMode:0,captureRules:0,grants:[],
    protected:false,administrator:false,restrictions:{...emptyRestrictions},bindings:[],headerRules:{cdr:[],message:[]}}
  const promote=nativeChange.parse({...account,id:7,password:undefined,administrator:true})
  assert.equal(adminFlag(nativeChange.parse({...account,id:7,password:undefined}),target,true),undefined)
  assert.equal(adminFlag(promote,target,true),1)
  assert.equal(adminFlag(promote,{...target,bindings:undefined,headerRules:{}},true),1)
  assert.equal(status(()=>adminFlag(promote,target,false)),403)
  for(const limited of [{restrictions:{...emptyRestrictions,ips:'192.0.2.1'}},{restrictions:{...emptyRestrictions,vlans:'12'}},
    {bindings:[{sensorId:1,description:''}]},{headerRules:{cdr:[{key:'x',pattern:'1'}]}}] as Partial<NativeEntry>[])
    assert.equal(status(()=>adminFlag(promote,{...target,...limited},true)),422)
  for(const unknown of [{restrictions:null},{restrictions:undefined},{bindings:null},{headerRules:{message:null}}] as Partial<NativeEntry>[])
    assert.equal(status(()=>adminFlag(promote,{...target,...unknown},true)),403)
  // Another administrator: the flag is kept without a write, cleared on request, never kept on a limited profile.
  const chief={...target,administrator:true}
  assert.equal(adminFlag(promote,chief,true),undefined)
  assert.equal(adminFlag(promote,chief,false),undefined)
  assert.equal(adminFlag(nativeChange.parse({...account,id:7,password:undefined}),chief,true),0)
  assert.equal(adminFlag(nativeChange.parse({...account,id:7,password:undefined,administrator:false,group:3,grants:[]}),chief,true),0)
  assert.equal(status(()=>adminFlag(nativeChange.parse({...account,id:7,password:undefined,administrator:false}),chief,false)),403)
  assert.equal(status(()=>adminFlag(promote,{...chief,restrictions:{...emptyRestrictions,domains:'example.org'}},true)),422)
  // A limit typed into the same form counts, clearing one in the same form does not.
  assert.equal(status(()=>adminFlag(nativeChange.parse({...account,administrator:true,restrictions:{numbers:'1001'}}),undefined,true)),422)
  assert.equal(adminFlag(nativeChange.parse({...account,id:7,password:undefined,administrator:true,restrictions:{ips:''},bindings:[]}),
    {...target,restrictions:{...emptyRestrictions,ips:'192.0.2.1'},bindings:[{sensorId:1,description:''}]},true),1)
})


test('the stock Name field is required for a new user, optional on edit and never written without rights',()=>{
  const status=(run:()=>unknown)=>{ try { return run() } catch(e) { return (e as {statusCode:number}).statusCode } }
  const named=nativeChange.parse({...account,fullName:'Test Person'})
  const plain=nativeChange.parse(account)
  for(const fullName of ['',' Test','Test ','a'.repeat(257),'Te\nst','\u{1F600}'])
    assert.equal(nativeChange.safeParse({...account,fullName}).success,false,JSON.stringify(fullName))
  assert.ok(nativeChange.safeParse({...account,fullName:'Имя Фамилия',group:3,grants:[]}).success)
  const team={auditMode:0,captureRules:0,kind:'group',name:'team',enabled:true,revision:'a'.repeat(64),grants:[]}
  assert.equal(nativeChange.safeParse({...team,fullName:'Team'}).success,false)
  // New user: the stock form would refuse an empty name, so WebUI never creates one where it can write the column.
  assert.equal(displayName(named,false,true,false),'Test Person')
  assert.equal(status(()=>displayName(plain,false,true,false)),400)
  assert.equal(displayName(plain,false,false,false),undefined)
  assert.equal(status(()=>displayName(named,false,false,false)),403)
  // Existing user: only a changed value is sent and written.
  assert.equal(displayName(plain,true,true,false),undefined)
  assert.equal(displayName(named,true,true,false),'Test Person')
  assert.equal(status(()=>displayName(named,true,false,false)),403)
  // A latin1 column cannot hold other scripts.
  const local=nativeChange.parse({...account,fullName:'Имя Фамилия'})
  assert.equal(displayName(local,false,true,false),'Имя Фамилия')
  assert.equal(status(()=>displayName(local,false,true,true)),400)
  assert.equal(displayName(nativeChange.parse({...account,fullName:'José'}),false,true,true),'José')
  assert.equal(displayName(nativeChange.parse(team),false,true,false),undefined)
})

test('the user form accepts the stock 2FA requirement and key removal for users only',()=>{
  for(const extra of [{require2fa:true},{require2fa:false},{removeOtp:true},{require2fa:true,removeOtp:true,group:3,grants:[]}])
    assert.ok(nativeChange.safeParse({...account,id:7,password:undefined,...extra}).success,JSON.stringify(extra))
  for(const extra of [{removeOtp:false},{require2fa:1},{secret:''},{req_2fa:1}])
    assert.equal(nativeChange.safeParse({...account,...extra}).success,false,JSON.stringify(extra))
  const team={auditMode:0,captureRules:0,kind:'group',name:'team',enabled:true,revision:'a'.repeat(64),grants:[]}
  for(const extra of [{require2fa:true},{removeOtp:true}]) assert.equal(nativeChange.safeParse({...team,...extra}).success,false)
})
