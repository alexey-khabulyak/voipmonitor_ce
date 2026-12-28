// From a Linux release, run --official against the disposable reference GUI before and after WebUI.
// Stop the reference GUI for the default (WebUI) run. --fingerprint is for synthetic fixtures only.
// Never log a CDR, an HTTP response, SQL values, session cookies or passwords.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync,readFileSync,readdirSync,rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve,join } from 'node:path'
import { createInterface } from 'node:readline'
import type { RowDataPacket } from 'mysql2/promise'

assert.equal(process.platform,'linux')
assert.notEqual(process.getuid?.(),0)
const db=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^NUXT_DB_(NAME|HOST|PORT|USER|PASSWORD|CA)$/.test(k)))
const password=process.env.VOIPUI_TEST_PASSWORD
assert.ok(/^vuiform[a-f0-9]{12}$/.test(db.NUXT_DB_NAME || '') && db.NUXT_DB_NAME===db.NUXT_DB_USER)
assert.ok(password && db.NUXT_DB_HOST && db.NUXT_DB_CA && db.NUXT_DB_PASSWORD)
const mysql:typeof import('mysql2/promise')=createRequire(resolve('server/index.mjs'))('mysql2/promise')
const sql=await mysql.createConnection({
  host:db.NUXT_DB_HOST,port:Number(db.NUXT_DB_PORT || 3306),database:db.NUXT_DB_NAME,
  user:db.NUXT_DB_USER,password:db.NUXT_DB_PASSWORD,ssl:{ca:readFileSync(db.NUXT_DB_CA),rejectUnauthorized:true},
  dateStrings:true,supportBigNumbers:true,bigNumberStrings:true,
})
const official = process.argv.includes('--official')
try {
  const rows=async(query:string)=>(await sql.execute<RowDataPacket[]>(query))[0]
  await sql.query('START TRANSACTION READ ONLY')
  const [check]=await rows(`select
    (select count(*) from users) profiles,
    (select count(*) from users u join \`groups\` g on g.id=u.id_group where u.username='reader25'
      and g.name='LabReaders' and g.can_cdr=1 and g.is_admin=0) readers,
    (select count(*) from users where username='admin25' and is_admin=1) admins,
    (select count(*) from users where username='denied25' and can_cdr=0 and is_admin=0) denied,
    (select count(*) from daily_reports) schedules, (select count(*) from alerts) alerts,
    (select count(*) from cdr) calls, (select count(*) from cdr_next) media`)
  assert.ok(check)
  for(const [key,value] of Object.entries({profiles:3,readers:1,admins:1,denied:1,schedules:0,alerts:0,calls:100,media:0}))
    assert.equal(Number(check[key]),value,key)
  if(!official) {
    const [grants]=await sql.query<RowDataPacket[]>('SHOW GRANTS')
    assert.ok(grants.length && grants.every(row=>/^GRANT (USAGE ON \*\.\*|SELECT ON `?vuiform[a-f0-9]{12}`?\.\*) TO /.test(String(Object.values(row)[0]))))
  }
  const expected=await rows(`select ID,calldate,callend,id_sensor,caller,called,duration,connect_duration,progress_time,
    inet_ntoa(sipcallerip) as source,inet_ntoa(sipcalledip) as destination,sipcallerport as sourcePort,
    sipcalledport as destinationPort,lastSIPresponseNum,payload
    from cdr order by calldate desc,ID desc limit 100`)
  if(official || process.argv.includes('--fingerprint')) {
    assert.ok(expected.every(r=>r.source==='192.0.2.1' && r.destination==='192.0.2.2'), 'Synthetic CDR required')
  }
  // Compare only the selected CDR, group and access fields. Omit session and login metadata.
  const profiles=await rows('select id,username,id_group,is_admin,blocked,can_cdr,can_audit,can_pcap from users order by id')
  const groups=await rows('select id,name,is_admin,blocked,can_cdr,can_audit,can_pcap from `groups` order by id')
  const fingerprint=createHash('sha256').update(JSON.stringify([profiles,groups,expected])).digest('hex')
  await sql.commit()
  if(official) await verifyOfficial()
  else await verifyWebUi(expected)
  if(process.argv.includes('--fingerprint')) console.log('Snapshot',fingerprint)
} finally {
  await sql.end()
}

async function verifyOfficial() {
  const port = Number(process.env.VOIPUI_TEST_GUI_PORT)
  assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535)
  const origin = 'http://127.0.0.1:' + port
  for (const user of ['reader25', 'denied25', 'admin25']) {
    const headers = { origin, referer: origin + '/admin.php', 'X-Requested-With': 'XMLHttpRequest' }
    const login = await fetch(origin + '/php/model/sql.php', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(30000),
      body: new URLSearchParams({ module: 'login', user, pass: password!, language: 'en' }),
    })
    assert.ok(login.ok && (await login.json()).success === true, user + ' GUI login')
    // The GUI can rotate PHPSESSID during login. Send the final value for each cookie.
    const cookies = new Map<string,string>()
    for (const header of login.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0]!
      cookies.set(pair.slice(0, pair.indexOf('=')), pair)
    }
    const cookie = [...cookies.values()].join('; ')
    assert.ok(cookie)
    const page = await fetch(origin + '/admin.php', {
      headers: { ...headers, cookie }, redirect: 'manual', signal: AbortSignal.timeout(30000),
    })
    const html = await page.text()
    assert.ok((page.ok || page.status === 302) && html.includes('app-2026') && html.includes(user), user + ' GUI session')
    const logout = await fetch(origin + '/php/model/sql.php', {
      method: 'POST', headers: { ...headers, cookie }, redirect: 'error', signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ module: 'logout' }),
    })
    await logout.body?.cancel()
    assert.ok(logout.ok, user + ' GUI logout')
    console.log('PASS original GUI session', user)
  }
}

async function verifyWebUi(expected:RowDataPacket[]) {
  const instant=(date:string)=>Date.parse(date.replace(' ','T')+'Z')
  const stamp=(time:number)=>new Date(time).toISOString().slice(0,19)+'Z'
  const from=stamp(instant(expected.at(-1)!.calldate))
  const to=stamp(instant(expected[0]!.calldate)+1000)
  const answered=expected.filter(r=>r.connect_duration!==null).length
  console.log('PASS isolated SELECT-only account, three GUI profiles, primary group and 100 CDR')

  const dir=mkdtempSync(join(tmpdir(),'voipui-reference-'))
  let server:ReturnType<typeof spawn>|undefined
  try {
    server=spawn(process.execPath,['server/index.mjs'],{stdio:['ignore','pipe','ignore'],
      env:{...db,NODE_ENV:'production',NITRO_HOST:'127.0.0.1',NITRO_PORT:'0',VOIPUI_AUTH_SOURCE:'voipmonitor',
        CREDENTIALS_DIRECTORY:dir,
        VOIPUI_SMTP_FILE:join(dir,'missing.json'),TMPDIR:dir}})
    const log=createInterface({input:server.stdout!})
    const [line]=await once(log,'line',{signal:AbortSignal.timeout(15000)})
    const site=/^Listening on (http:\/\/127\.0\.0\.1:\d+)\/?$/.exec(line)?.[1]
    assert.ok(site)
    let cookie=''
    async function request(route:string,status=200,body?:object) {
      const res=await fetch(site+'/api/'+route,{method:body?'POST':'GET',headers:{origin:site!,cookie,'content-type':'application/json'},
        body:body ? JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)})
      assert.equal(res.status,status,route.split('?')[0]+' HTTP '+res.status+', expected '+status)
      if(status!==200)await res.body?.cancel()
      return res
    }
    async function login(name:string) {
      cookie=''
      const res=await request('auth',200,{action:'login',name,password})
      cookie=res.headers.get('set-cookie')!.split(';')[0]!
      await res.body?.cancel()
      const auth=await (await request('auth')).json()
      assert.equal(auth.identity.provider,'voipmonitor')
      return auth.identity.grants as string[]
    }
    const route='calls?'+new URLSearchParams({from,to,size:'25'})
    await request(route,401)
    const grantsReader=await login('reader25')
    assert.ok(grantsReader.includes('calls') && !grantsReader.includes('users') && !grantsReader.includes('pcap'))
    let index=0
    for(let page=1;page<=4;page++) {
      const batch=await (await request(route+'&page='+page)).json()
      assert.equal(batch.total,100)
      assert.equal(batch.answered,answered)
      assert.equal(batch.rows.length,25)
      for(const row of batch.rows) {
        const match=expected[index++]!
        for(const field of Object.keys(match)) {
          const value=match[field]
          const ok=value===null ? row[field]===null : ['duration','connect_duration','progress_time'].includes(field)
            ? typeof row[field]==='number' && row[field]===Number(value) : row[field]===value
          assert.ok(ok,'Mismatch in '+field+' at position '+index)
        }
      }
    }
    assert.equal(index,100)
    console.log('PASS 4 CDR pages, 15 fields per row and totals, answered:',answered)
    await request('native-access',403)
    await (await request('auth',200,{action:'logout'})).body?.cancel()
    await request(route,401)
    const denied=await login('denied25')
    assert.ok(!denied.includes('calls'))
    await request(route,403)
    const admin=await login('admin25')
    assert.ok(admin.includes('users') && admin.includes('groups'))
    assert.equal((await (await request(route)).json()).total,100)
    assert.deepEqual(readdirSync(dir),[])
    console.log('PASS group reader, denied user, administrator and invalidated session')
  } finally {
    if(server?.pid && server.exitCode===null && !server.signalCode) {
      const exit=once(server,'exit')
      server.kill()
      const timer=setTimeout(()=>server?.kill('SIGKILL'),3000)
      await exit
      clearTimeout(timer)
    }
    rmSync(dir,{recursive:true,force:true})
  }
}
