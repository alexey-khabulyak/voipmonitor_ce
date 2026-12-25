// Linux Playwright only, with HTTP fixtures and no connection to a sensor.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

assert.equal(process.platform,'linux')
const {chromium}=await import('playwright-core')
const executablePath=chromium.executablePath()
assert.ok(executablePath.startsWith('/ms-playwright/') && existsSync(executablePath))
Object.assign(process.env,{VOIPUI_AUTH_SOURCE:'voipmonitor',NITRO_HOST:'127.0.0.1',NITRO_PORT:'13103'})
await import(pathToFileURL(resolve('.output/server/index.mjs')).href)
const browser=await chromium.launch({executablePath,headless:true})
let passed=false
try {
  for(const width of [1366,740,390,320]) {
    const page=await browser.newPage({viewport:{width,height:768}})
    page.setDefaultTimeout(12000)
    let reads=0,writes=0
    let language='en'
    let format='{date}_{time}_{caller}_{called}_{id}'
    await page.route('**/api/**',route=>{
      const req=route.request()
      const path=new URL(req.url()).pathname
      const id='gui:1'
      if(path==='/api/auth') return route.fulfill({json:{identity:{id,provider:'voipmonitor',
        name:'test',pending:false,grants:['sensors','system']}}})
      if(path==='/api/preferences') {
        if(req.method()==='PUT') language=req.postDataJSON().value
        return route.fulfill({json:{account:id,masked:false,settings:{language:{value:language,revision:1}}}})
      }
      if(path==='/api/system') {
        if(req.method()==='PUT') {writes++;format=req.postDataJSON().format}
        else reads++
        return route.fulfill({json:{revision:writes+1,format}})
      }
      return route.fulfill({json:{}})
    })
    await page.goto('http://127.0.0.1:13103/system')
    const entry=page.locator('#navigation a[href="/system"]')
    await page.locator('#navigation a[href="/sensors"]').waitFor({state:'attached'})
    await page.waitForURL('**/access')
    assert.equal(await entry.count(),0)
    assert.equal(await page.locator('#format').count(),0)
    assert.equal(reads+writes,0)
    console.log('PASS',width,'native menu and direct link')
    await page.close()
  }
  passed=true
} catch(error) {
  console.error(error)
} finally {
  await browser.close()
  process.exit(passed?0:1)
}
