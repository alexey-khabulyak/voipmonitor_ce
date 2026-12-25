// Linux only. Run from the project root after build, with playwright-core and
// its matching Chromium installed in an isolated container without networking.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

assert.equal(process.platform,'linux')
const { chromium }=await import('playwright-core')
const executablePath=chromium.executablePath()
assert.ok(executablePath.startsWith('/ms-playwright/') && existsSync(executablePath))

// Use the real native upgrade handler without a session cookie. Mock HTTP only.
// No database, external provider, sensor or production user is required.
Object.assign(process.env,{VOIPUI_AUTH_SOURCE:'voipmonitor',NITRO_HOST:'127.0.0.1',NITRO_PORT:'13103'})
await import(pathToFileURL(resolve('.output/server/index.mjs')).href)
// Observe the HTTP status at the loopback proxy. Chromium exposes a failed
// upgrade to the page only as an abnormal socket close.
const statuses:number[]=[]
const proxy=createServer((req,res)=>{
  const upstream=request({hostname:'127.0.0.1',port:13103,path:req.url,headers:req.headers,method:req.method},response=>{
    res.writeHead(response.statusCode!,response.headers)
    response.pipe(res)
  })
  req.pipe(upstream)
})
proxy.on('upgrade',(req,socket)=>{
  const upstream=request({hostname:'127.0.0.1',port:13103,path:req.url,headers:req.headers},response=>{
    statuses.push(response.statusCode!)
    response.resume()
    socket.end('HTTP/1.1 '+response.statusCode+' Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  upstream.on('upgrade',(_response,upgraded)=>{
    statuses.push(101)
    upgraded.destroy()
    socket.destroy()
  })
  upstream.end()
})
await new Promise<void>(done=>proxy.listen(13104,'127.0.0.1',done))
const browser=await chromium.launch({executablePath,headless:true})
let ok=false
try {
  const identity={id:'gui:1',provider:'voipmonitor',name:'test',grants:[],pending:false}
  for(const mode of ['revoked','changed','offline','unavailable','active'] as const) {
    const page=await browser.newPage()
    page.setDefaultTimeout(7000)
    statuses.length=0
    let reads=0,loads=0
    const probes:number[]=[]
    page.on('load',()=>loads++)
    await page.route('**/api/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(path==='/api/auth') {
        reads++
        if(reads>1) {
          probes.push(Date.now())
          if(mode==='offline' && reads===2) return route.abort('internetdisconnected')
          if(mode==='unavailable' && reads===2) return route.fulfill({status:503,json:{}})
          if(mode==='changed') return route.fulfill({json:{identity:{...identity,id:'gui:2'}}})
          if(mode!=='active') return route.fulfill({json:{identity:null}})
        }
        return route.fulfill({json:{identity}})
      }
      if(path==='/api/preferences') return route.fulfill({json:{account:identity.id,masked:false,
        settings:{confirmClose:{value:'1'}}}})
      await route.fulfill({json:{}})
    })
    await page.goto('http://127.0.0.1:13104/access')
    if(mode==='active') {
      await page.waitForTimeout(3600)
      assert.equal(loads,1)
      assert.ok(await page.locator('.workspace').isVisible())
      assert.ok(probes.length>=2 && probes.length<=3)
      assert.ok(probes[1]!-probes[0]!>=850)
    } else if(mode==='changed') {
      // The next page load starts a new session with the replacement profile.
      await page.waitForFunction(()=>performance.getEntriesByType('navigation').some(n=>(n as PerformanceNavigationTiming).type==='reload'))
      await page.locator('.workspace').waitFor()
    } else {
      await page.locator('.signin input[autocomplete="username"]').waitFor()
      assert.equal(await page.locator('.workspace').count(),0)
      if(mode==='offline' || mode==='unavailable') {
        assert.ok(statuses.length>=2)
        assert.ok(probes[1]!-probes[0]!>=850)
      }
    }
    console.log('upgrade',mode,statuses)
    assert.ok(statuses.length>0 && statuses.every(status=>status===401),mode+' statuses '+statuses)
    console.log(mode,'HTTP 401 on upgrade, session checks',probes.length,'loads',loads)
    await page.close()
  }
  ok=true
} catch (error) {
  console.error(error)
} finally {
  proxy.close()
  await browser.close()
  process.exit(ok?0:1)
}
