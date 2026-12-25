import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reportCsv, type ReportFilters } from '../shared/reports.ts'
import { scheduleDefault, scheduleSettings } from '../shared/reportSchedule.ts'
import { aggregateReportRows, reportData } from '../server/utils/report-data.ts'
import { deliveryStatus } from '../shared/mail.ts'
import { retryDeliveryAt, sendSmtpMail, smtpRecipients } from '../server/utils/mail.ts'

const now = Date.parse('2026-12-18T03:00:00Z')
const recipients = ['first@example.test', 'second@example.test']
const settings = { ...scheduleDefault, zone:'Europe/Moscow' as const, enabled: true, recipients }
const generate = async (filters: ReportFilters) => reportData(filters, await aggregateReportRows(filters, { bins:[], traffic:[], streams:[] }))!
function temp(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'voipui-mail-'))
  t.after(() => rmSync(dir, { recursive:true, force:true }))
  return dir
}

test('existing schedules opt out, addresses are bounded and the relay stays server-side', t => {
  const { recipients: _, mailLanguage: __, ...legacy } = settings
  assert.deepEqual(scheduleSettings.parse(legacy).recipients, [])
  for (const patch of [{ recipients:['one@example.test\r\nBcc: other@example.test'] },
    { recipients:[recipients[0], 'FIRST@example.test'] }, { host:'localhost' }, { mailLanguage:'de' },
    { recipients:Array.from({ length:11 }, (_, i) => i + '@example.test') }])
    assert.equal(scheduleSettings.safeParse({ ...settings, ...patch }).success, false)
  const file = join(temp(t),'smtp.json')
  process.env.VOIPUI_SMTP_FILE = file
  t.after(() => { delete process.env.VOIPUI_SMTP_FILE })
  const relay = { host:'smtp.example.test', port:587, from:'sender@example.test', recipients }
  for (const patch of [{ security:'loopback' },{ security:'loopback', host:'127.0.0.1', auth:{user:'name',pass:'secret'} }]) {
    writeFileSync(file, JSON.stringify({ ...relay, ...patch }))
    assert.deepEqual(smtpRecipients(), [])
  }
  writeFileSync(file, JSON.stringify({ ...relay, security:'starttls', auth:{user:'name',pass:'secret'} }))
  assert.deepEqual(smtpRecipients(), recipients)
})

test('native local relay is opt-in, requires explicit destinations and respects SMTP credential precedence',t=>{
  const dir=temp(t)
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  process.env.CREDENTIALS_DIRECTORY=dir
  delete process.env.VOIPUI_SMTP_FILE
  delete process.env.VOIPUI_LOCAL_MAIL_RECIPIENTS
  process.env.VOIPUI_LOCAL_MAIL_FROM='sender@example.invalid'
  assert.deepEqual(smtpRecipients(),[])
  const list=Array.from({length:15},(_,i)=>i+'@example.invalid')
  process.env.VOIPUI_LOCAL_MAIL_RECIPIENTS=list.join(',')
  assert.deepEqual(smtpRecipients(),list)
  writeFileSync(join(dir,'smtp.json'),'bad')
  assert.deepEqual(smtpRecipients(),[])
  process.env.VOIPUI_SMTP_FILE=join(dir,'missing')
  assert.deepEqual(smtpRecipients(),[])
})
