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
    page.setDefaultTimeout(5000)
    const login={max_bad_login_attempt:5,password_expiration_days:60,relogin_after_inactivity:15,logout_after_inactivity:30}
    const status={fullName:true,loginIps:true,require2fa:true,blockedReason:true,passwordExpired:true}
    const rights={create:true,edit:true,complete:true,adminCreate:true,adminEdit:true,statusCreate:status,statusEdit:status,
      loginCreate:Object.keys(login),loginEdit:Object.keys(login)}
    const base={enabled:true,grants:[],auditMode:0,captureRules:0,group:null,loginIps:'',login,passwordExpired:false}
    const directory={revision:'0'.repeat(64),rights:{user:rights,group:rights},
      users:[{...base,id:8,name:'operator',fullName:'Operator',email:null}],
      groups:[{...base,id:9,name:'Support',login:{...login,max_bad_login_attempt:3}}]}
    let language='en'
    const writes:Record<string,unknown>[]=[]
    await page.route('**/api/**',route=>{
      const req=route.request()
      const path=new URL(req.url()).pathname
      const id='gui:1'
      if(path==='/api/auth') return route.fulfill({json:{identity:{id,provider:'voipmonitor',
        name:'test',pending:false,grants:['users','groups']}}})
      if(path==='/api/preferences') {
        if(req.method()==='PUT') language=req.postDataJSON().value
        return route.fulfill({json:{account:id,masked:false,settings:{language:{value:language,revision:1}}}})
      }
      if(path==='/api/native-access') {
        if(req.method()==='PUT') writes.push(req.postDataJSON())
        return route.fulfill({json:directory})
      }
      return route.fulfill({json:{}})
    })
    await page.goto('http://127.0.0.1:13103/access')
    await page.locator('header.vm-bar .push + button').click()
    const editor=page.locator('form.editor')
    const name=editor.locator('[name=name]')
    const full=editor.locator('[name=full_name]')
    const password=editor.locator('input[type=password]')
    const limit=editor.locator('[name=max_bad_login_attempt]')
    const submit=editor.locator('footer button.primary')
    async function checkLayout(required:number) {
      await name.waitFor()
      assert.equal(await editor.locator('label .required').count(),required)
      assert.ok(await editor.locator('label .required').evaluateAll(stars=>stars.every(star=>{
        const range=document.createRange()
        range.selectNodeContents(star.parentElement!.firstChild!)
        const text=range.getBoundingClientRect()
        const mark=star.getBoundingClientRect()
        return mark.left>=text.right && mark.top<text.bottom && mark.bottom>text.top
      })))
      assert.ok(await editor.locator('.field').evaluateAll(rows=>rows.every(row=>{
        const field=row.querySelector<HTMLInputElement>('input,select,textarea')!
        const label=field.labels?.[0]
        const hint=field.getAttribute('aria-describedby')
        return !!label && !!label.querySelector('.required')===field.required &&
          (!hint || !!document.getElementById(hint)?.innerText.trim())
      })))
      const rects=await editor.locator('.stacked .control').evaluateAll(fields=>fields.map(el=>el.getBoundingClientRect().toJSON()))
      assert.equal(rects.length,required===3?12:13)
      assert.ok(rects.every((rect,i)=>rect.x===rects[0].x && (!i || rect.top>=rects[i-1].bottom)))
      assert.ok(await editor.locator('.vm-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }
    await checkLayout(3)
    await submit.click()
    assert.equal(writes.length,0)
    await name.fill('support')
    await full.fill('Test '.repeat(50).trim())
    await password.fill('example-only-123')
    await limit.fill('101')
    await submit.click()
    assert.equal(writes.length,0)
    await limit.fill('6')
    await page.locator('select.language').selectOption('ru')
    await editor.getByText('Параметры входа',{exact:true}).waitFor()
    await checkLayout(3)
    assert.equal(await name.inputValue(),'support')
    assert.match(await editor.locator('#username-help').innerText(),/логин/)
    await submit.click()
    await editor.waitFor({state:'hidden'})
    assert.equal(writes[0]?.name,'support')
    assert.deepEqual(writes[0]?.login,{max_bad_login_attempt:6})
    await page.reload()
    await page.locator('.row-actions button').first().click()
    await checkLayout(2)
    assert.equal(await password.getAttribute('required'),null)
    assert.match(await editor.locator('#password-help').innerText(),/без изменений/)
    await editor.locator('[name=group]').selectOption('9')
    assert.equal(await limit.isDisabled(),true)
    assert.equal(await limit.inputValue(),'3')
    await editor.locator('[name=group]').selectOption({index:0})
    assert.equal(await limit.inputValue(),'5')
    await full.fill('Test operator')
    await submit.click()
    await editor.waitFor({state:'hidden'})
    assert.equal(writes[1]?.fullName,'Test operator')
    assert.ok(!('password' in writes[1]!))
    console.log('PASS',width,'create, edit, required fields, layout, inherited settings and EN/RU')
    await page.close()
  }
  passed=true
} catch(error) {
  console.error(error)
} finally {
  await browser.close()
  process.exit(passed?0:1)
}
