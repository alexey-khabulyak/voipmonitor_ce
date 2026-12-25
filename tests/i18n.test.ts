import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { english, translate } from '../shared/i18n.ts'
import { summaryValue } from '../shared/cdrSummary.ts'
import { csvEncoder } from '../server/utils/cdr-csv.ts'

test('UI messages and labels in shared schemas have English translations', () => {
  const sources = ['app/**/*.vue', 'app/**/*.ts', 'shared/*.ts', 'server/utils/cdr-csv.ts', 'server/utils/sip-flow.ts']
  const missing = new Set<string>()
  for (const file of globSync(sources)) {
    if (file.endsWith('i18n.ts')) continue
    const code = readFileSync(file, 'utf8')
    for (const [, value] of code.matchAll(/'([^'\n]*[а-яё№][^'\n]*)'/gi)) {
      if (!Object.hasOwn(english, value!)) missing.add(file + ' ' + value)
    }
  }
  assert.deepEqual([...missing], [])
  for (const [source, target] of Object.entries(english)) {
    assert.ok(target.trim() && !/[а-яё]/i.test(target), source)
    assert.deepEqual(source.match(/\{\w+\}/g)?.sort(), target.match(/\{\w+\}/g)?.sort(), source)
  }
})

test('interpolation and summary formatting preserve user text and SIP values', () => {
  const t = (text: string) => translate('en', text)
  const name = 'Звонки (CDR) $& {name}'
  assert.equal(translate('en', 'Сохранено «{name}»', { name }), 'Saved “' + name + '”')
  assert.equal(translate('ru', 'Сохранено «{name}»', { name }), 'Сохранено «' + name + '»')
  assert.equal(summaryValue('summaryCodec', 'missing', t), 'No data')
  assert.equal(summaryValue('summaryGroupA', 'other', t), 'No group')
  assert.equal(summaryValue('callerName', 'Без группы', t), 'Без группы')
  assert.equal(t('User-Agent'), 'User-Agent')
})

test('CSV uses the selected language for headings and hangup party only', () => {
  for (const excel of [true, false]) {
    const en = csvEncoder('all', 'UTC', excel, 'en')
    const ru = csvEncoder('all', 'UTC', excel, 'ru')
    const row = { callerName: 'Номер', whohanged: 'callee' } as Parameters<typeof en.line>[0]
    assert.doesNotMatch(en.header, /[а-яё]/i)
    assert.match(en.header, /"Start \(UTC\)"/)
    assert.match(en.header, /"Talk time, s"/)
    assert.match(ru.header, /"Разговор, с"/)
    assert.match(en.line(row), /"Called \(B\)"/)
    assert.match(ru.line(row), /"Куда \(B\)"/)
    assert.match(en.line(row), /"Номер"/)
  }
})
