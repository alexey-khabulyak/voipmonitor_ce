// No environment file, external host or supplied database. Test data lives
// in a disposable MySQL or MariaDB container, with a random password and loopback port.
import { execFileSync,spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createPool } from 'mysql2'
import { Kysely,MysqlDialect } from 'kysely'
import { database as journalDatabase, sessionDatabase, mysqlOptions, type Schema } from '../server/utils/db.ts'
import { identityStore } from '../server/utils/identities.ts'
import { nativeSession,readNativeAccount } from '../server/utils/native-auth.ts'
import { nativeDirectory } from '../server/utils/native-access.ts'
import { nativeManagerPair } from '../server/utils/native-manager.ts'
import { nativeRegistry } from '../server/utils/native-sensors.ts'
import { nativeHostLabels } from '../server/utils/native-ip-lookup.ts'
import { migrationPlan } from '../ops/gui-database.ts'
import { requiredReads } from './gui-cutover.integration.ts'
import { wizard } from './installer-shell.ts'

const password=randomBytes(32).toString('hex')
const initial=randomBytes(24).toString('hex')
const database='test_clean'
const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',windowsHide:true,
  env:{...process.env,MYSQL_ROOT_PASSWORD:password}}).trim()
const maria=process.argv.find(arg=>arg.startsWith('--mariadb='))?.slice('--mariadb='.length)
if (maria!==undefined) assert.ok(['10.11','11.4','11.8'].includes(maria),'Unsupported MariaDB test image')
// Unlike MySQL, MariaDB does not provide a CA file in its data directory.
// Generate a short-lived self-signed certificate inside the disposable container.
const caPath=maria?'/tmp/test-cert.pem':'/var/lib/mysql/ca.pem'
const server=maria ? [
  '--entrypoint','sh','mariadb:'+maria,'-ec',`
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \\
      -keyout /tmp/test-key.pem -out /tmp/test-cert.pem 2>/dev/null
    chown mysql:mysql /tmp/test-key.pem
    exec docker-entrypoint.sh mariadbd --skip-log-bin --ssl-cert=/tmp/test-cert.pem --ssl-key=/tmp/test-key.pem
  `,
] : ['mysql:8.0','--skip-log-bin']
const id=docker('run','--rm','--detach','--pull=never','--tmpfs','/var/lib/mysql','-e','MYSQL_ROOT_PASSWORD',
  '-e','MYSQL_DATABASE='+database,'-p','127.0.0.1::3306',...server)
assert.match(id,/^[a-f0-9]{64}$/)
const dir=mkdtempSync(join(tmpdir(),'voipui-install-'))
try {
  const port=Number(docker('port',id,'3306/tcp').split(':').at(-1))
  assert.ok(port>0)
  for(let i=0;;i++) {
    if(docker('exec',id,'sh','-c','test -s '+caPath+' && echo ready || echo waiting')==='ready') break
    if(i>=60) throw Error('Container CA unavailable')
    await sleep(600)
  }
  const ca=docker('exec',id,'cat',caPath)
  const caFile=join(dir,'ca.pem')
  writeFileSync(caFile,ca)
  const pool=createPool({host:'127.0.0.1',port,database,user:'root',password,dateStrings:true,
    ssl:{ca,rejectUnauthorized:true}})
  const db=new Kysely<Schema>({dialect:new MysqlDialect({pool})})
  try {
    const sql=async(q:string)=>(await pool.promise().query(q))[0]
    for(let i=0;;i++) {
      try { await sql('select 1');break } catch(error) { if(i>=50 || (error as {code?:string}).code==='ER_ACCESS_DENIED_ERROR') throw error; await sleep(600) }
    }
    console.log('Database:',(await sql('select version() as version') as {version:string}[])[0]!.version)
    const config=join(dir,'config'),secret=join(dir,'admin')
    const connectionFile=(dbName:string,dbUser='root',dbPassword=password)=>writeFileSync(config,['VOIPUI_AUTH_SOURCE=voipmonitor','NUXT_DB_TLS=verify-ca','NUXT_DB_CA='+caFile,'NUXT_DB_HOST=127.0.0.1',
      'NUXT_DB_PORT='+port,'NUXT_DB_NAME='+dbName,'NUXT_DB_USER='+dbUser,'NUXT_DB_PASSWORD='+dbPassword].join('\n'),{mode:0o600})
    connectionFile(database)
    writeFileSync(secret,initial+'\n',{mode:0o600})
    const run=(command:string,...args:string[])=>{
      const r=spawnSync(process.execPath,['ops/gui-database.ts',command,'--config',config,...args],
        {windowsHide:true,encoding:'utf8',timeout:60000})
      if(r.error) throw r.error
      assert.ok(![initial,password].some(s=>(r.stdout+r.stderr).includes(s)))
      return {code:r.status,text:r.stdout+r.stderr}
    }
    const args=['--database',database,'--admin','Test Admin','--password-file',secret]
    const install=(...extra:string[])=>run('install',...args,...extra)
    const empty=install()
    assert.equal(empty.code,2)
    assert.match(empty.text,/No tables visible.*Start the VoIPmonitor sensor/)
    assert.deepEqual(await sql('show tables'),[])
    await sql('create table sensors(id_sensor int unsigned primary key,name varchar(256),host varchar(255),port int) engine=InnoDB')
    const partial=install()
    assert.equal(partial.code,2)
    assert.match(partial.text,/Missing or inaccessible sensor tables: filter_ip, .*cdr_next/)
    assert.deepEqual(await sql('show tables'),[{Tables_in_test_clean:'sensors'}])
    await sql('create table `system` (id int auto_increment primary key,type text,content text) engine=InnoDB')
    await sql("insert into sensors values(41,'Test','192.0.2.1',5029)")
    for(const table of ['filter_ip','filter_domain','filter_sip_header','filter_telnum'])
      await sql('create table '+table+'(id int primary key) engine=InnoDB')
    for(const table of ['cdr','cdr_next','cdr_ua','cdr_sip_response'] as const) {
      const cols=[...requiredReads[table],...(table==='cdr_next'?['fbasename']:[])]
      await sql('create table '+table+'('+cols.map(col=>{
        const type=['calldate','callend'].includes(col)?'datetime':
          ['ID','cdr_ID'].includes(col)?'bigint unsigned':['caller','called','fbasename'].includes(col)?'varchar(80)':'int'
        return col+' '+type
      }).join(',')+')')
    }
    const snapshot=()=>Promise.all(['sensors','cdr','filter_ip','filter_domain','filter_sip_header','filter_telnum']
      .map(table=>sql('show create table '+table)))
    const before=await snapshot()
    assert.equal(run('check').code,1)
    assert.equal(run('install','--database','other',...args.slice(2)).code,2)
    // Even an empty table with an unexpected definition must block resume.
    const first=migrationPlan()[0]!
    await sql(first.statement.replace('varchar(255)','varchar(120)'))
    assert.match(install('--resume').text,/Unexpected definition of telegram_chats/)
    assert.deepEqual(await sql("show tables like 'users'"),[])
    await sql('drop table telegram_chats')
    // Simulate interrupted DDL. Regular install refuses even a single existing table.
    for(const {statement} of migrationPlan().slice(0,12)) await sql(statement)
    assert.equal(install().code,2)
    const result=install('--resume')
    assert.equal(result.code,0,result.text)
    assert.match(result.text,/Created 131 GUI tables/)
    // Repeat the entire manual installation without an interruption.
    await sql('create database test_fresh')
    for(const table of ['sensors','filter_ip','filter_domain','filter_sip_header','filter_telnum',
      'cdr','cdr_next','cdr_ua','cdr_sip_response'])
      await sql('create table test_fresh.'+table+' like '+table)
    connectionFile('test_fresh')
    const fresh=run('install','--database','test_fresh',...args.slice(2))
    assert.equal(fresh.code,0,fresh.text)
    assert.match(fresh.text,/Created 143 GUI tables/)
    assert.equal(run('check').code,0)
    // DDL may also finish before the account transaction starts.
    await sql('create database test_last')
    for(const table of ['sensors','filter_ip','filter_domain','filter_sip_header','filter_telnum',
      'cdr','cdr_next','cdr_ua','cdr_sip_response'])
      await sql('create table test_last.'+table+' like '+table)
    const last=await pool.promise().getConnection()
    try {
      await last.query('use test_last')
      for(const {statement} of migrationPlan()) await last.query(statement)
    } finally {last.destroy()}
    connectionFile('test_last')
    const bootstrap=run('install','--database','test_last',...args.slice(2),'--resume')
    assert.equal(bootstrap.code,0,bootstrap.text)
    assert.match(bootstrap.text,/Created 0 GUI tables/)
    connectionFile(database)
    const check=run('check')
    assert.equal(check.code,0,check.text)
    assert.deepEqual(JSON.parse(check.text).issues,['No CDR'])
    assert.equal(install().code,2)
    assert.equal(install('--resume').code,2)
    assert.deepEqual(await snapshot(),before)
    const readPass=randomBytes(24).toString('hex')
    await pool.promise().query(maria ? "create user 'reader'@'%' identified by ?" :
      "create user 'reader'@'%' identified with caching_sha2_password by ?",[readPass])
    await sql("grant select on test_clean.* to 'reader'@'%'")
    // Exercise the interactive installer against the disposable server only.
    await sql('create database test_wizard')
    for(const table of ['sensors','filter_ip','filter_domain','filter_sip_header','filter_telnum',
      'cdr','cdr_next','cdr_ua','cdr_sip_response'])
      await sql('create table test_wizard.'+table+' like '+table)
    await sql("grant select,create,references,insert,lock tables on test_wizard.* to 'reader'@'%'")
    const pem=caFile.replaceAll('\\','/').replace(/^([A-Za-z]):/,(_,drive:string)=>'/'+drive.toLowerCase())
    const inputs=['127.0.0.1',String(port),'test_wizard','verify-ca',pem,'UTC','reader',readPass]
    const setup=['admin',initial,initial,'','','yes']
    const bad=wizard(['2',...inputs.slice(0,-1),'invalid',...setup],true)
    assert.equal(bad.code,1,bad.output)
    assert.match(bad.output,/ER_ACCESS_DENIED_ERROR/)
    assert.match(bad.output,/Database server rejected the login/)
    assert.match(bad.output,/Database connection failed/)
    if(!maria) {
      // Test a cold account without an opt-in, then explicitly allow key retrieval.
      writeFileSync(config,['VOIPUI_AUTH_SOURCE=voipmonitor','NUXT_DB_HOST=127.0.0.1',
        'NUXT_DB_PORT='+port,'NUXT_DB_NAME=test_wizard','NUXT_DB_USER=reader','NUXT_DB_PASSWORD='+readPass].join('\n'))
      const refused=run('check')
      assert.equal(refused.code,2)
      assert.match(refused.text,/PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED/)
      assert.match(refused.text,/NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true/)
      assert.ok(!refused.text.includes(readPass))
    }
    assert.deepEqual(await sql("show tables from test_wizard like 'users'"),[])
    const plain=[...inputs.slice(0,3),'','yes',...inputs.slice(5)]
    const installed=wizard(['2',...plain,...setup],true)
    assert.equal(installed.code,0,installed.output)
    assert.equal(installed.config.NUXT_DB_TLS,'disabled')
    assert.equal(installed.config.NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL,'true')
    assert.equal(installed.config.NUXT_DB_CA,undefined)
    assert.match(installed.output,/Created 143 GUI tables/)
    assert.equal(installed.temporary,false)
    assert.equal(installed.config.NUXT_DB_USER,'reader')
    assert.ok(installed.config.NUXT_DB_PASSWORD===readPass)
    await sql("revoke create,references,insert,lock tables on test_wizard.* from 'reader'@'%'")
    // Reset the MySQL authentication cache between paths.
    const coldStart=()=>maria?Promise.resolve():sql('FLUSH PRIVILEGES')
    await coldStart()
    const reused=wizard(['1',...plain,'','','yes','yes'],true)
    assert.equal(reused.code,0,reused.output)
    assert.doesNotMatch(reused.output,/Created |GUI installed/)
    assert.deepEqual(await sql('select username from test_wizard.users'),[{username:'admin'}])
    await coldStart()
    Object.assign(globalThis,{useRuntimeConfig:()=>({dbHost:'127.0.0.1',dbPort:port,dbName:'test_wizard',dbUser:'reader',dbPassword:readPass,
      dbAllowPublicKeyRetrieval:true})})
    const plainPool=createPool(mysqlOptions())
    try {
      const [rows]=await plainPool.promise().query("show session status like 'Ssl_cipher'")
      assert.deepEqual(rows,[{Variable_name:'Ssl_cipher',Value:''}])
    } finally {
      await plainPool.promise().end()
      Reflect.deleteProperty(globalThis,'useRuntimeConfig')
    }
    if(process.argv.includes('--docker')) {
      const {checkCompose}=await import('./compose.integration.ts')
      await sql('create table test_wizard.`system` like test_clean.`system`')
      await sql("grant insert,update,delete on test_wizard.sensors to 'reader'@'%'")
      await sql("grant insert(type,content) on test_wizard.`system` to 'reader'@'%'")
      await sql("update test_wizard.users set can_write_cdr=1 where username='admin'")
      await sql("insert into test_wizard.cdr(ID,calldate,caller,called,duration) values(101,utc_timestamp()-interval 5 minute,'1001','1002',45),(102,utc_timestamp()-interval 4 minute,'1002','1003',60)")
      await sql("insert into test_wizard.cdr_next(cdr_ID,calldate,fbasename) select ID,calldate,concat('test-',ID) from test_wizard.cdr")
      await sql("insert into test_wizard.cdr_note(cdr_id,note) values(102,'preserve')")
      await coldStart()
      await checkCompose(dir,id,undefined,readPass,initial,coldStart,maria?'MariaDB':'MySQL')
      await sql("revoke insert(type,content) on test_wizard.`system` from 'reader'@'%'")
      await sql("grant delete on test_wizard.cdr to 'reader'@'%'")
      await sql("grant delete on test_wizard.cdr_next to 'reader'@'%'")
      await checkCompose(dir,id,ca,readPass,initial,coldStart,maria?'MariaDB':'MySQL')
      assert.deepEqual(await sql("select ID from test_wizard.cdr"),[{ID:102}])
      assert.deepEqual(await sql("select cdr_ID from test_wizard.cdr_next"),[{cdr_ID:102}])
      assert.deepEqual(await sql("select cdr_id from test_wizard.cdr_note"),[{cdr_id:102}])
      assert.deepEqual(await sql("select type from test_wizard.`system`"),[{type:'manager_key'}])
      assert.deepEqual(await sql("select id_sensor from test_wizard.sensors"),[])
    }
    for(const test of [bad,installed,reused])
      assert.ok(![initial,password,readPass].some(s=>test.output.includes(s)))
    connectionFile(database,'reader',readPass)
    const limited=run('check')
    assert.equal(limited.code,0,limited.text)
    // Exercise both production pools against the disposable SELECT-only account.
    Object.assign(globalThis,{useRuntimeConfig:()=>({dbHost:'127.0.0.1',dbPort:port,dbName:database,
      dbUser:'reader',dbPassword:readPass,dbCa:caFile,dbTls:'verify-ca'})})
    const reader=sessionDatabase(),journal=journalDatabase()
    const release=Promise.withResolvers<void>(),busy=Promise.withResolvers<void>()
    let active=0,timedOut=false
    const held=Promise.all(Array.from({length:4},()=>journal.connection().execute(async()=>{
      if(++active===4) busy.resolve()
      await release.promise
    })))
    held.catch(busy.reject)
    const timeout=setTimeout(()=>{timedOut=true;release.resolve()},10000)
    try {
      await busy.promise
      const store=identityStore((name,attempt)=>readNativeAccount(reader,name,attempt))
      const token=await store.login('127.0.0.1','Test Admin',initial)
      const login=await store.refresh(token,'127.0.0.1')
      assert.ok(login?.grants.includes('calls'))
      assert.equal(login.nativeActions?.changePassword,undefined)
      const readonly=await nativeRegistry(reader)
      assert.equal(readonly.sensors[0]?.enabled,true)
      assert.deepEqual(readonly.native,{add:false,edit:false,remove:false,skipped:0,canDisable:false})
      await assert.rejects(nativeRegistry(reader,{revision:readonly.revision,sensors:[]}),{statusCode:403})
      assert.ok(!timedOut,'session verification must not wait for the journal')
      store.logout(token)
    } finally {
      clearTimeout(timeout)
      release.resolve()
      try {await held} finally {
        await Promise.all([reader.destroy(),journal.destroy()])
        Reflect.deleteProperty(globalThis,'useRuntimeConfig')
      }
    }
    const profile=await readNativeAccount(db,'Test Admin')
    const actor=nativeSession(profile,'127.0.0.1',initial)?.identity
    assert.ok(actor?.stockSensorKey && actor.grants.includes('users') && actor.grants.includes('calls'))
    assert.equal(nativeSession(profile,'127.0.0.1','wrong'),null)
    const {directory}=await nativeDirectory(db,actor,'127.0.0.1')
    assert.equal(directory.users.length,1)
    assert.equal(directory.sensorCatalog?.[0]?.number,41)
    const registry=await nativeRegistry(db)
    assert.equal(registry.sensors[0]?.id,41)
    assert.ok(registry.native.edit && registry.native.add && registry.native.remove)
    assert.equal(registry.native.canDisable,false)
    const second={id:42,name:'Second',host:'sensor.example.org',port:5029,enabled:true}
    const add={revision:registry.revision,sensors:[...registry.sensors,second]}
    await assert.rejects(nativeRegistry(db,{...add,sensors:[...registry.sensors,{...second,enabled:false}]}),{statusCode:400})
    assert.equal(await nativeManagerPair(db),undefined)
    const added=await nativeRegistry(db,add)
    assert.deepEqual(added.sensors,add.sensors)
    const pair=await nativeManagerPair(db)
    assert.ok(pair && !JSON.stringify(added).includes(pair.key))
    await assert.rejects(nativeRegistry(db,add),{statusCode:409})
    const edited=await nativeRegistry(db,{revision:added.revision,sensors:[...registry.sensors,{...second,port:5030}]})
    assert.equal(edited.sensors[1]?.port,5030)
    const restored=await nativeRegistry(db,{revision:edited.revision,sensors:registry.sensors})
    assert.deepEqual(restored.sensors,registry.sensors)
    assert.ok((await nativeManagerPair(db))?.key===pair.key)
    await sql("insert into `system` (type,content) values ('manager_key','invalid')")
    await assert.rejects(nativeRegistry(db,add),{statusCode:422})
    assert.deepEqual((await nativeRegistry(db)).sensors,registry.sensors)
    await sql("delete from `system` where content='invalid'")
    assert.deepEqual(await snapshot(),before)
    await sql("insert into hostname(id,name,ip,mask,port) values(1,'Test IP',inet_aton('192.0.2.3'),32,5060)")
    await sql('insert into hostname_sensors(hostname_id,sensor_id) values(1,41)')
    await assert.rejects(nativeRegistry(db,{revision:restored.revision,sensors:[]}),{statusCode:409})
    const labels=await nativeHostLabels(db,actor)
    assert.ok(labels?.(41,'192.0.2.3',5060))
    assert.ok(!labels?.(42,'192.0.2.3',5060))
    await sql('insert into users_sensors(user_id,sensor_id) values(1,41)')
    const restricted=nativeSession(await readNativeAccount(db,'Test Admin'),'127.0.0.1',initial)
    assert.equal(restricted?.identity.scopes?.[0]?.sensors,'41')
    // An isolated legacy fixture uses a separate GUI key and a disable flag.
    await sql('create database test_legacy')
    await sql('create table test_legacy.sensors(id int auto_increment primary key,id_sensor int unique,name varchar(256),host varchar(255),port int,`disable` tinyint) engine=InnoDB')
    await sql('create table test_legacy.`system` like test_clean.`system`')
    await sql('insert into test_legacy.`system` select * from test_clean.`system`')
    // Existing GUI with sensors.id: verify the check and login on a SELECT-only account.
    for(const table of [...Object.keys(requiredReads),'users_history','audit_log']) {
      if(table!=='sensors') await sql('create table test_legacy.`'+table+'` like test_clean.`'+table+'`')
    }
    await sql('insert into test_legacy.users select * from test_clean.users')
    await sql("grant select on test_legacy.* to 'reader'@'%'")
    connectionFile('test_legacy','reader',readPass)
    const cutover=run('check')
    assert.equal(cutover.code,0,cutover.text)
    assert.equal(JSON.parse(cutover.text).summary.admins,1)
    const existing=new Kysely<Schema>({dialect:new MysqlDialect({pool:createPool({host:'127.0.0.1',port,database:'test_legacy',
      user:'reader',password:readPass,ssl:{ca,rejectUnauthorized:true}})})})
    try {
      const current=nativeSession(await readNativeAccount(existing,'Test Admin'),'127.0.0.1',initial)?.identity
      assert.ok(current && !current.stockSensorKey && current.grants.includes('calls'))
    } finally { await existing.destroy() }
    const legacy=new Kysely<Schema>({dialect:new MysqlDialect({pool:createPool({host:'127.0.0.1',port,database:'test_legacy',
      user:'root',password,ssl:{ca,rejectUnauthorized:true}})})})
    try {
      const blank=await nativeRegistry(legacy)
      assert.ok(blank.native.canDisable)
      const first=await nativeRegistry(legacy,{revision:blank.revision,sensors:[second]})
      const disabled=await nativeRegistry(legacy,{revision:first.revision,sensors:[{...second,enabled:false}]})
      assert.equal(disabled.sensors[0]?.enabled,false)
      assert.ok((await nativeManagerPair(legacy))?.key===pair.key)
    } finally { await legacy.destroy() }
    console.log('PASS: fresh install, legacy GUI, SELECT-only login, stock keys, resume, existing GUI refused, admin login, ACL, aliases, sensor tables unchanged')
  } finally { await db.destroy() }
} finally {
  rmSync(dir,{recursive:true,force:true})
  docker('stop','-t','2',id)
}
