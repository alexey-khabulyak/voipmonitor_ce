// Run manually from a source checkout with Node 24. Never imported by Nitro.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs, parseEnv } from 'node:util'
import { createConnection, type Connection, type RowDataPacket } from 'mysql2/promise'
import { nativeUsername, passphrase } from '../shared/access.ts'
import { mysqlTransport } from '../server/utils/mysql-tls.ts'
import { inspectCutover, journalProbe, journalReads } from '../tests/gui-cutover.integration.ts'

class InstallError extends Error {}
function requireState(ok:unknown, message:string):asserts ok {
  if (!ok) throw new InstallError(message)
}

export function migrationPlan() {
  const sql=readFileSync(new URL('./migrations/001-gui.sql',import.meta.url),'utf8')
  const seen=new Set<string>()
  const plan=sql.replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean).map(statement=>{
    const name=/^CREATE TABLE `([a-z0-9_]+)` \(/.exec(statement)?.[1]
    requireState(name && !seen.has(name),'Invalid GUI migration')
    seen.add(name)
    return {name,statement}
  })
  requireState(plan.length===143 && seen.has('users'),'Incomplete GUI migration')
  return plan
}

const read=async(c:Connection,sql:string,params:string[]=[])=>(await c.query<RowDataPacket[]>(sql,params))[0]
const normalize=(ddl:string)=>ddl.replace(/\/\*!50100 ([\s\S]*?) \*\//g,'$1').replace(/\r/g,'').trim()

async function preflight(c:Connection,resume:boolean) {
  const plan=migrationPlan()
  const existing=new Set((await read(c,'select table_name as t from information_schema.tables where table_schema=database()'))
    .map(r=>String(r.t).toLowerCase()))
  const targets=['sensors','filter_ip','filter_domain','filter_sip_header','filter_telnum']
  const missing=[...targets,...Object.keys(journalReads)].filter(name=>!existing.has(name))
  const hint='Check the database name and SELECT grants. Start the VoIPmonitor sensor on this database and wait for it to create its tables before retrying.'
  requireState(existing.size>0,'No tables visible in the selected database. '+hint)
  requireState(!missing.length,'Missing or inaccessible sensor tables: '+missing.join(', ')+'. '+hint)
  const columns=await read(c,`select table_name t, column_name col, column_type kind, column_key pk, engine as storageEngine
    from information_schema.columns join information_schema.tables using(table_schema,table_name)
    where table_schema=database() and table_name in (${targets.map(()=>'?').join(',')})`,targets)
  for(const name of targets) {
    const sensor=name==='sensors'
    const keys=columns.filter(r=>r.t===name && r.pk==='PRI')
    const column=sensor?'id_sensor':'id'
    const type=sensor?'int unsigned':'int'
    requireState(keys.length===1 && keys[0]?.storageEngine==='InnoDB' && keys[0].col===column && keys[0].kind===type,
      'Incompatible table '+name+'. Expected InnoDB with primary key '+column+' ('+type+').')
  }
  // Validate real CDR columns and grants even when there are no calls yet.
  await read(c,journalProbe(false))
  requireState(!columns.some(r=>r.t==='sensors' && r.col==='id'),'GUI sensor extensions already exist')
  const present=plan.filter(p=>existing.has(p.name))
  requireState(!present.length || resume,'GUI tables already exist. Use db:check for an existing installation.')
  // MySQL commits DDL per statement. Only resume a matching, empty prefix.
  for(const [index,{name,statement}] of present.entries()) {
    requireState(plan[index]?.name===name,'Unexpected GUI tables. Refusing to resume.')
    const ddl=(await read(c,'show create table ??',[name]))[0]?.['Create Table']
    requireState(typeof ddl==='string' && normalize(ddl)===normalize(statement),'Unexpected definition of '+name)
    requireState(!(await read(c,'select 1 from ?? limit 1',[name])).length,'Existing GUI data in '+name)
  }
  return plan.slice(present.length)
}

export async function installGui(c:Connection,database:string,admin:string,password:string,resume=false) {
  requireState(nativeUsername.safeParse(admin).success && !/[\uD800-\uDFFF]/.test(admin),'Invalid GUI administrator name')
  requireState(passphrase.safeParse(password).success && !/[\r\n\0]/.test(password),'Expected a single password of 12 to 128 characters')
  const status=(await read(c,'select database() db,@@foreign_key_checks fk,@@version v'))[0]!
  requireState(status.db===database && status.fk===1 && /^8\./.test(status.v),'Expected the selected MySQL 8 sensor database with foreign keys enabled')
  const lock=createHash('sha256').update('voipmonitor-gui-install:'+database).digest('hex')
  requireState((await read(c,'select get_lock(?,0) acquired',[lock]))[0]?.acquired===1,'Installation already in progress')
  try {
    const remaining=await preflight(c,resume)
    for(const {name,statement} of remaining) {
      try { await c.query(statement) }
      catch(error) { throw new InstallError('Cannot create '+name+' ('+errorCode(error)+'). Check grants and use --resume after correction.') }
    }
    await c.beginTransaction()
    try {
      requireState(!(await read(c,'select id from users limit 1 for update')).length,'GUI accounts already exist')
      const digest=createHash('sha256').update(password,'utf8').digest('hex')
      await c.execute(`insert into users(username,name,password,is_admin,blocked,password_expired,can_cdr)
        values(?,?,?,1,0,0,1)`,[admin,admin,digest])
      const result=await inspectCutover((sql,args)=>read(c,sql,args))
      requireState(result.summary?.admins===1 && result.summary.readers===1 &&
        result.issues.every(issue=>issue==='No CDR'),'GUI checks failed. Administrator creation rolled back.')
      await c.commit()
    } catch(error) { await c.rollback(); throw error }
    return remaining.length
  } finally { await read(c,'select release_lock(?)',[lock]) }
}

function errorCode(error:unknown) {
  const code=(error as {code?:string})?.code
  return code && /^[A-Z0-9_]+$/.test(code) ? code : 'FAILED'
}

async function main() {
  const [command,...args]=process.argv.slice(2)
  const {values}=parseArgs({args,options:{
    config:{type:'string'}, database:{type:'string'}, admin:{type:'string'},
    'password-file':{type:'string'}, resume:{type:'boolean'},
  }})
  const install=command==='install'
  requireState((install || command==='check') && values.config,'Use db:install or db:check with --config <file>')
  const env=parseEnv(readFileSync(values.config,'utf8'))
  const database=env.NUXT_DB_NAME
  requireState(env.VOIPUI_AUTH_SOURCE==='voipmonitor' && database && database.trim()===database &&
    !['mysql','sys','information_schema','performance_schema'].includes(database.toLowerCase()) &&
    env.NUXT_DB_HOST && env.NUXT_DB_USER && env.NUXT_DB_PASSWORD,'Expected native WebUI database settings')
  if(install) requireState(database===values.database && values.admin && values['password-file'],
    'Specify --database <NUXT_DB_NAME> --admin <login> --password-file <path>')
  else requireState(!values.resume && !values.admin && !values['password-file'] && !values.database,'db:check only accepts --config')
  const c=await createConnection({
    host:env.NUXT_DB_HOST, port:Number(env.NUXT_DB_PORT||3306), database,
    user:env.NUXT_DB_USER, password:env.NUXT_DB_PASSWORD, connectTimeout:5000,
    ...mysqlTransport(env.NUXT_DB_HOST,env.NUXT_DB_CA || '/etc/voipmonitor-ce/mysql-ca.pem',
      env.NUXT_DB_TLS,env.NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL),
    charset:'UTF8MB4_UNICODE_CI', multipleStatements:false,
  })
  try {
    if(install) {
      const password=readFileSync(values['password-file']!,'utf8').replace(/\r?\n$/,'')
      const count=await installGui(c,database,values.admin!,password,values.resume)
      console.log('Created '+count+' GUI tables and one administrator. Run db:check with the runtime configuration.')
    } else {
      await c.query('START TRANSACTION READ ONLY')
      const result=await inspectCutover((sql,args)=>read(c,sql,args))
      await c.rollback()
      console.log(JSON.stringify(result))
      if(result.issues.some(issue=>issue!=='No CDR')) process.exitCode=1
    }
  } finally { await c.end() }
}

if(import.meta.main) main().catch(error=>{
  // Driver messages may contain SQL parameters. Do not print them.
  console.error(error instanceof InstallError ? error.message : 'Database check or installation failed: '+errorCode(error))
  if(errorCode(error)==='ER_ACCESS_DENIED_ERROR') {
    console.error('MySQL rejected the login. Check the MySQL username, password and whether the account allows connections from this host.')
  }
  if(errorCode(error)==='PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') {
    console.error('MySQL requested full authentication. Choose verified TLS or, on a trusted network only, set NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true with NUXT_DB_TLS=disabled.')
    console.error('Without TLS, traffic is unencrypted and a substituted RSA key can expose the password.')
  }
  process.exitCode=2
})
