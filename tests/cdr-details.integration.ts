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
  for(const lang of ['en','ru']) {
    const page=await browser.newPage({viewport:{width:1366,height:768}})
    page.setDefaultTimeout(7500)
    await page.addInitScript(lang=>localStorage.setItem('voipmonitor.language',lang),lang)
    const identity={id:'gui:1',provider:'voipmonitor',name:'test',grants:['calls','details','sip'],pending:false}
    const row={ID:'1',calldate:'2026-12-23 16:00:00',caller:'1001',called:'1002',duration:10,
      connect_duration:6,lastSIPresponseNum:200,a_mos_min_mult10:null,b_mos_min_mult10:null}
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname
      const json=path==='/api/auth'?{identity}:path==='/api/calls'?{
        revision:'r',updated:Date.now(),refreshIn:null,total:1,size:25,average:0,answered:0,
        rows:[row],notedKeys:[],ticketKeys:[],totalsKey:'k'}:
        path.endsWith('/record')?{...row,ID:'2'}:path.endsWith('/overview')?{timing:{}}:
        path.endsWith('/sip')?{messages:[],skipped:0,limited:false,partial:false}:{}
      return route.fulfill({json})
    })
    await page.goto('http://127.0.0.1:13103/calls#cdr-invalid')
    const tr=page.locator('main.cdr tbody tr').first()
    await tr.waitFor()
    await page.waitForFunction(()=>location.hash!=='#cdr-invalid')
    const before=page.url()
    await tr.click()
    const dialog=page.locator('.call-details')
    await dialog.locator('.window-toggle').click()
    await dialog.locator('.tabs button').filter({hasText:'SDP'}).click()
    await page.evaluate(()=>{location.hash=location.hash.replace('#cdr-1-','#cdr-2-')})
    await dialog.locator('.identifiers span').filter({hasText:'CDR #2'}).waitFor()
    assert.equal(await dialog.locator('.tabs button[aria-pressed=true]').innerText(),'SDP')
    assert.ok((await dialog.boundingBox())!.width>1300)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await page.waitForURL(before)
    assert.equal(await tr.count(),1)
    console.log('PASS',lang,'invalid URL repair, leg change, SDP selection, full size and close')
    await page.close()
  }
  passed=true
} catch(error) {
  console.error(error)
} finally {
  await browser.close()
  process.exit(passed?0:1)
}
