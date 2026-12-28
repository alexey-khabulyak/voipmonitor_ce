// Called from clean-install.integration.ts --docker with its disposable MySQL.
// Run the built images on the test database's network namespace, never on a host port.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export async function checkCompose(dir:string, mysql:string, ca:string|undefined, password:string, initial:string, coldStart:()=>Promise<unknown>, engine:'MySQL'|'MariaDB') {
  const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',windowsHide:true}).trim()
  const cfg=join(dir,ca?'runtime-tls':'runtime-plain')
  const target='/etc/voipmonitor-ce'
  mkdirSync(cfg)
  chmodSync(cfg,0o750)
  const gid=String(statSync(cfg).gid)
  for(const [name,value] of Object.entries({
    'database.env':['VOIPUI_AUTH_SOURCE=voipmonitor',
      ...(ca ? ['NITRO_HOST=127.0.0.1','NUXT_DB_TLS=verify-ca','NUXT_DB_CA='+target+'/mysql-ca.pem'] :
        ['NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true']),
      'NUXT_DB_HOST=127.0.0.1','NUXT_DB_PORT=3306','NUXT_DB_NAME=test_wizard','NUXT_DB_USER=reader',
      'NUXT_DB_PASSWORD='+password].join('\n'),
    ...(ca ? {'mysql-ca.pem':ca} : {}),
  })) {
    writeFileSync(join(cfg,name),value)
    chmodSync(join(cfg,name),0o640)
  }
  const image=process.env.TEST_WEBUI_IMAGE || 'voipmonitor-ce:local'
  const setup=process.env.TEST_SETUP_IMAGE || 'voipmonitor-ce:setup'
  const result=docker('run','--rm','--pull=never','--read-only','--network','container:'+mysql,
    '--cap-drop','ALL','--user','10001:'+gid,'--mount','type=bind,src='+cfg+',dst='+target+',readonly',
    setup,'node','ops/gui-database.ts','check','--config',target+'/database.env')
  assert.equal(JSON.parse(result).summary.admins,1)
  await coldStart()
  const override=join(dir,'override.json')
  writeFileSync(override,JSON.stringify({services:{webui:{image,network_mode:'container:'+mysql,restart:'no'}}}))
  const compose=(...args:string[])=>execFileSync('docker',['compose','-p','voipui-check-'+mysql.slice(0,12),
    '-f','compose.yaml','-f',override,...args],{windowsHide:true,encoding:'utf8',
    env:{...process.env,COMPOSE_DISABLE_ENV_FILE:'true',VOIPUI_CONFIG_DIR:cfg,VOIPUI_GID:gid}}).trim()
  try {
    compose('up','--no-build','--pull','never','-d','--wait','--wait-timeout','90')
    const container=compose('ps','-q','webui')
    assert.match(container,/^[a-f0-9]{64}$/)
    const info=JSON.parse(docker('inspect',container))[0]
    assert.equal(info.State.Health.Status,'healthy')
    assert.equal(info.HostConfig.ReadonlyRootfs,true)
    assert.ok(!JSON.stringify(info).includes(password))
    const checks=String.raw`import {existsSync} from "node:fs"
      if (!process.getuid() || existsSync("ops/gui-database.ts")) process.exit(1)
      import {networkInterfaces} from "node:os"
      import {request} from "node:http"
      import {randomBytes} from "node:crypto"
      const address=Object.values(networkInterfaces()).flat().find(row=>row.family==="IPv4" && !row.internal)?.address
      if(!address) throw Error("Missing test network")
      const lan="http://"+address+":3100"
      const local="http://127.0.0.1:3100"
      const base=${!!ca} ? local : lan
      if(base===local && await fetch(lan).catch(()=>null)) throw Error("Loopback override ignored")
      const foreign=await fetch(base+"/api/auth",{headers:{origin:"http://foreign.example"}})
      if(foreign.status!==403) throw Error("Unexpected cross-origin access")
      const status = await fetch(base+"/api/auth")
      if(!status.ok || (await status.json()).identity!==null) throw Error("Anonymous access")
      const rejected = await fetch(base+"/api/auth",{method:"POST",
        headers:{"Content-Type":"application/json","Origin":base},
        body:JSON.stringify({action:"login",name:"admin",password:"invalid",code:"invalid"})})
      if(rejected.status!==400 || rejected.headers.has("set-cookie")) throw Error("Unexpected login schema")
      const res=await fetch(base+"/api/auth",{method:"POST",
        headers:{"Content-Type":"application/json","Origin":base},
        body:JSON.stringify({action:"login",name:"admin",password:await new Promise(r=>{
          let value="";process.stdin.on("data",c=>value+=c);process.stdin.on("end",()=>r(value))
        })})})
      if(!res.ok || !(await res.json()).ok || !res.headers.get("set-cookie")) throw Error("Login failed: "+res.status)
      const origin=base
      const cookie=res.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ")
      function upgrade(origin,cookie) {
        return new Promise((resolve,reject)=>{
          const req=request(base+"/api/live",{headers:{origin,cookie,connection:"Upgrade",upgrade:"websocket",
            "x-real-ip":"192.0.2.10","Sec-WebSocket-Version":"13","Sec-WebSocket-Key":randomBytes(16).toString("base64")}})
          req.on("upgrade",(response,socket)=>{ socket.destroy(); resolve(response.statusCode) })
          req.on("response",response=>{ response.resume(); resolve(response.statusCode) })
          req.on("error",reject).setTimeout(5000,()=>req.destroy(Error("Upgrade timed out"))).end()
        })
      }
      for(const [source,token,expected] of [["http://foreign.example",cookie,403],[base,"",401],[base,cookie,101]]) {
        const status=await upgrade(source,token)
        if(status!==expected) throw Error("WebSocket expected "+expected+", got "+status)
      }
      const profile = await fetch(origin+"/api/auth",{headers:{cookie,"x-real-ip":"192.0.2.10"}})
      const {identity} = await profile.json()
      if(!profile.ok || identity?.provider!=="voipmonitor" || !identity.id.startsWith("gui:") || !identity.grants.includes("deleteCdr") || identity.cdrDeleteEnabled!==${!!ca})
        throw Error("Unexpected administrator profile")
      for (const path of ["/api/preferences","/api/calls/templates","/api/native-reports?view=definitions","/api/native-alerts"]) {
        const response=await fetch(origin+path,{headers:{cookie}})
        if(!response.ok) throw Error(path+" failed: "+response.status)
      }
      const diagnostic=await fetch(origin+"/api/diagnostics",{headers:{cookie}})
      const database=(await diagnostic.json()).rows?.find(row=>row.source==="mysql")
      if(!diagnostic.ok || database?.engine!=="${engine}" || database.tls!==${!!ca} || database.status!=="ok")
        throw Error("Unexpected database diagnostics: "+diagnostic.status+" "+JSON.stringify(database))
      const calls=await fetch(origin+"/api/calls?hours=24",{headers:{cookie}})
      if(!calls.ok) throw Error("CDR request failed: "+calls.status)
      const {rows}=await calls.json()
      if(rows.length!==2 || rows.some(r=>r.callId!=="test-"+r.ID)) throw Error("Unexpected CDR rows")
      const filtered=await fetch(origin+"/api/calls?hours=24&callId=test-101",{headers:{cookie}})
      const matches=(await filtered.json()).rows
      if(!filtered.ok || matches?.length!==1 || matches[0].ID!=="101") throw Error("Call-ID filter failed")
      const stats=await fetch(origin+"/api/calls/summary",{method:"POST",
        headers:{cookie,origin,"Content-Type":"application/json"},
        body:JSON.stringify({filters:{hours:24},updated:Date.now(),dimension:"summarySip"})})
      const summary=await stats.json()
      if(!stats.ok || summary.total!==2 || summary.rows?.[0]?.calls!==2) throw Error("CDR summary failed: "+stats.status)
      async function remove(id,status) {
        const {ID,calldate}=rows.find(r=>r.ID===id)
        const reply=await fetch(origin+"/api/calls/delete",{method:"POST",
          headers:{cookie,origin,"Content-Type":"application/json"},
          body:JSON.stringify({confirm:"delete-cdr-only",keys:[{ID,calldate}]})})
        if(reply.status!==status) throw Error("Unexpected CDR deletion response "+reply.status+" expected "+status)
      }
      await remove("102",${ca?409:403})
      await remove("101",${ca?200:403})
      async function registry(update) {
        const reply=await fetch(origin+"/api/sensors"+(update?"":"/status"),{
          method:update?"PUT":"GET",headers:{origin,cookie,"Content-Type":"application/json"},
          body:JSON.stringify(update)
        })
        if(!reply.ok) throw Error("Sensor request failed: "+reply.status+" for "+(update?.sensors[0]?.port ?? (update?"delete":"read")))
        const data=await reply.json()
        if(/"(key|iv|credentials)"\s*:/.test(JSON.stringify(data))) throw Error("Manager secret exposed")
        return data
      }
      let state=await registry()
      if(!state.native.add || state.native.canDisable || state.sensors.length) throw Error("Unexpected initial registry")
      const sensor={id:42,name:"Test",host:"127.0.0.1",port:15029,enabled:true}
      for(const sensors of [[sensor],[{...sensor,port:15030}],[]]) {
        await registry({revision:state.revision,sensors})
        state=await registry()
        if(state.sensors.length!==sensors.length || state.sensors[0]?.port!==sensors[0]?.port)
          throw Error("Sensor settings did not persist")
      }`
    execFileSync('docker',['exec','-i',container,'node','--input-type=module','-e',checks],
      {windowsHide:true,input:initial})
    console.log('PASS: setup image, Compose health, GUI login, database diagnostics, CDR, Call-ID, summary, deletion permissions, preferences, templates, reports, alerts and sensor CRUD with database TLS '+(ca?'enabled':'disabled'))
  } finally { compose('down','--volumes') }
}
