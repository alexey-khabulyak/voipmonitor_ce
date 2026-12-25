import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCdrPeriod } from '../server/utils/native-cdr-period.ts'
import { nativeCdrPeriod, nativeCdrStart } from '../shared/nativeCdrPeriod.ts'
import { defaultQuery, initialJournalQuery, journalCutoff, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'
import { callFilters } from '../server/utils/filters.ts'

test('only literal GUI period settings are read, without executing PHP or returning unrelated values',()=>{
  const text=`<?php
define('MYSQL_PASS', 'hidden');
/*
define('DEFAULT_CDR_TYPE_INTERVAL','today');
*/
define('DEFAULT_CDR_INTERVAL', '3');
`
  assert.deepEqual(parseCdrPeriod(text),{type:'specified_days',days:3})
  assert.deepEqual(parseCdrPeriod(text+'define("DEFAULT_CDR_TYPE_INTERVAL", "last_15m");'),{type:'last_15m'})
  assert.deepEqual(parseCdrPeriod("define ( 'DEFAULT_CDR_INTERVAL', 0 ); // stock"),{type:'specified_days',days:0})
  assert.equal(parseCdrPeriod(text+text),null)
  for(const raw of ['','// define("DEFAULT_CDR_INTERVAL",5);',"define('DEFAULT_CDR_INTERVAL', getenv('DAYS'));",
    "define('DEFAULT_CDR_TYPE_INTERVAL','unknown');","define('DEFAULT_CDR_INTERVAL','-2');",
    "define('DEFAULT_CDR_INTERVAL','500000');","define('DEFAULT_CDR_TYPE_INTERVAL','constructor');"])
    assert.equal(parseCdrPeriod(raw),null)
})

test('native presets follow GUI minute rounding, calendar dates and week boundaries',()=>{
  const now=Date.parse('2026-03-01T22:04:59.999Z')
  const start=(type:string,days?:string)=>nativeCdrStart(nativeCdrPeriod(type,days)!,'Europe/Moscow',now)
  assert.equal(start('specified_days'),'2026-03-01T21:00:00Z')
  assert.equal(start('specified_days','3'),'2026-02-26T21:00:00Z')
  assert.equal(start('last_15m'),'2026-03-01T21:49:00Z')
  assert.equal(start('last_24h'),'2026-02-28T22:04:00Z')
  assert.equal(start('this_hour'),'2026-03-01T22:00:00Z')
  assert.equal(start('last_week_time'),'2026-02-22T22:04:00Z')
  assert.equal(start('last_week'),'2026-02-22T21:00:00Z')
  assert.equal(start('this_week_m'),start('today'))
  assert.equal(start('this_week_s'),start('yesterday'))
  assert.equal(start('prev_month'),'2026-01-31T21:00:00Z')
  assert.equal(start('this_month'),'2026-02-28T21:00:00Z')
  // GUI subtracts 24 elapsed hours before selecting the local calendar day.
  assert.equal(nativeCdrStart({type:'specified_days',days:1},'America/New_York',
    Date.parse('2026-03-09T04:30:00Z')),'2026-03-07T05:00:00Z')
})

test('native open ranges stay live on refresh and preserve an explicit 24-hour choice in links',()=>{
  const from='2026-03-01T21:00:00Z'
  const first=initialJournalQuery(from)
  assert.equal(first.hours,undefined)
  assert.equal(first.to,undefined)
  assert.deepEqual(parseJournalLink(viewFragment(first,[]))?.query,first)
  const now=Date.parse(from)
  const to=journalCutoff(first,now)
  assert.equal(to,'2026-03-01T21:00:01Z')
  assert.equal(journalCutoff(first,now+60000),'2026-03-01T21:01:01Z')
  assert.equal(journalCutoff({from,to:to!},now+60000),to)
  assert.equal(callFilters.parse({...first,to}).to,to)
  assert.equal(parseJournalLink(viewFragment({...first,timeField:'callend'},[])),null)
  assert.deepEqual(initialJournalQuery(),defaultQuery)
  assert.equal(viewFragment(defaultQuery,[]),'')
  const explicit=viewFragment(defaultQuery,[],false,true)
  assert.ok(explicit)
  assert.equal(parseJournalLink(explicit)?.query.hours,24)
})
