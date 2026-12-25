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
  const identity={id:'gui:1',provider:'voipmonitor',name:'test',grants:['calls'],pending:false}
  await Promise.all([[1366,'en'],[740,'ru'],[320,'en'],[390,'ru']].map(async pair=>{
    const [width,language]=pair as [number,string]
    const page=await browser.newPage({viewport:{width,height:768}})
    page.setDefaultTimeout(12000)
    await page.addInitScript(lang=>localStorage.setItem('voipmonitor.language',lang),language)
    const calls:(string|undefined)[]=[]
    await page.route('**/api/**',async route=>{
      const req=route.request()
      const path=new URL(req.url()).pathname
      if(path==='/api/auth') return route.fulfill({json:{identity}})
      if(path==='/api/calls') {
        calls.push(req.headers()['x-cdr-totals'])
        if(calls.length===1 || calls.length===5) return route.fulfill({status:413,json:{statusCode:413,statusMessage:'Narrow the period or filters'}})
        if(calls.length===6) return route.fulfill({status:413,json:{statusCode:413,statusMessage:'Time period filter supports up to 366 days'}})
        return route.fulfill({json:{revision:'r',updated:Date.now(),refreshIn:null,total:72,size:25,average:0,answered:0,
          rows:[{ID:String(calls.length),calldate:'2026-12-23 16:00:00',caller:'1001',called:'1002',duration:10,
            connect_duration:6,lastSIPresponseNum:200,a_mos_min_mult10:null,b_mos_min_mult10:null}],
          notedKeys:[],ticketKeys:[],totalsKey:'page-'+calls.length}})
      }
      return route.fulfill({json:{}})
    })
    await page.goto('http://127.0.0.1:13103/calls')
    const panel=page.locator('main.cdr')
    const alert=panel.locator('.empty').filter({hasText:language==='ru'?'Превышено время запроса':'Query timed out'})
    await alert.waitFor()
    assert.ok(await alert.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
    await page.waitForTimeout(5500)
    assert.equal(calls.length,1)
    const refresh=panel.getByRole('button',{name:language==='ru'?'Обновить':'Refresh',exact:true})
    const next=panel.getByRole('button',{name:language==='ru'?'Далее':'Next',exact:true})
    await refresh.click()
    await next.click()
    await panel.locator('.pagination span').filter({hasText:/2 (of|из) 3/}).waitFor()
    await refresh.click()
    await panel.locator('.pagination span').filter({hasText:/2 (of|из) 3/}).waitFor()
    assert.deepEqual(calls,[undefined,undefined,'page-2',undefined])
    await refresh.click()
    await panel.locator('.link-notice[role=alert]').waitFor()
    assert.equal(await panel.locator('tbody tr').count(),1)
    await refresh.click()
    await panel.locator('.empty').filter({hasText:'366'}).waitFor()
    assert.equal(await panel.locator('tbody tr').count(),0)
    console.log('PASS',language,width,'timeout pause, manual retry, page reuse, fresh manual totals')
    await page.close()
  }))
  passed=true
} catch(error) {
  console.error(error)
} finally {
  await browser.close()
  process.exit(passed?0:1)
}
