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
  const identity={id:'gui:1',provider:'voipmonitor',name:'test',grants:['capture','sensors'],pending:false}
  const rules={revision:'a'.repeat(64),sensors:[],rights:{},rows:[],reload:true}
  for(const [width,language] of [[1366,'en'],[740,'ru'],[320,'en'],[390,'ru']] as const) {
    const page=await browser.newPage({viewport:{width,height:768}})
    page.setDefaultTimeout(7500)
    await page.addInitScript(lang=>localStorage.setItem('voipmonitor.language',lang),language)
    page.on('dialog',dialog=>dialog.accept())
    let commands=0
    await page.route('**/api/**',async route=>{
      const request=route.request()
      const path=new URL(request.url()).pathname
      if(path==='/api/auth') return route.fulfill({json:{identity}})
      if(path==='/api/capture') {
        if(request.method()==='GET') return route.fulfill({json:rules})
        assert.deepEqual(request.postDataJSON(),{action:'reload',revision:rules.revision})
        commands++
        if(commands===2) return route.fulfill({status:422,json:{}})
        if(commands===3) return route.fulfill({status:503,json:{}})
        return route.fulfill({json:{...rules,skippedSensors:commands===1?[42,43]:[]}})
      }
      return route.fulfill({json:{}})
    })
    await page.goto('http://127.0.0.1:13103/capture')
    const panel=page.locator('.native-capture')
    const reload=panel.getByRole('button',{name:language==='ru'?'Загрузить на сенсоры':'Reload sensors'})
    const result=panel.locator('[role=status]')
    for(const pattern of language==='ru'
      ? [/Пропущены.*#42, #43/s,/Команда не отправлена/,/Не все сенсоры/,/Все сенсоры подтвердили/]
      : [/Only enabled.*#42, #43/s,/No command was sent/,/Some sensors did not confirm/,/All sensors acknowledged/]) {
      await reload.click()
      await result.filter({hasText:pattern}).waitFor()
      if(commands>1) assert.doesNotMatch(await result.innerText(),/#42/)
      assert.ok(await result.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }
    assert.equal(commands,4)
    console.log('PASS',language,width,'partial, none, failed, acknowledged')
    await page.close()
  }
  passed=true
} catch(error) {
  console.error(error)
} finally {
  await browser.close()
  process.exit(passed?0:1)
}
