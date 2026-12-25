import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRules, validPattern } from '../shared/cdrRules.ts'
import { callFilters } from '../server/utils/filters.ts'

test('CDR pattern syntax keeps numbers, +, * and # literal outside explicit R()', () => {
  assert.deepEqual(parseRules(' +001*#, !ab_c=%, R(^500[0-9]{4}$)'), [
    {exclude:false, regex:false, value:'+001*#'},
    {exclude:true, regex:false, value:'ab=_c==%'},
    {exclude:false, regex:true, value:'^500[0-9]{4}$'},
  ])
  for (const v of ['^[+]?[0-9]+$', '17145787[2-9]', '^\\d{4}$', '^foo\\.bar$', '^[0-9A-D]+$', '^\\*31\\#', '^#31#\\d+$'])
    assert.ok(validPattern(v), v)
  assert.equal(validPattern('\\\\#'), false)
  for (const v of ['a,,b', '!', '!!abc','R()', 'R(abc', 'R((a+)+)', 'R(.*.*)', 'R([9-0])',
    'R((?=b))', 'R([0-9]{90})', 'R(a|b)', 'R(\\1)', 'R(a{32}b{32}c{32}d{32}e)', 'x,'.repeat(12)+'x'])
    assert.equal(parseRules(v), null, v)
})
test('CDR requires explicit syntax and validates method, event ranges and digits', () => {
  for (const bad of [{method:'INVALID'}, {methodMin:'1'}, {method:'ACK',methodMin:'5',methodMax:'2'},
    {inviteMin:'256'}, {dtmfMin:'10', dtmfMax:'2'}, {dtmfSequence:'x'}, {dtmfSequence:'1'.repeat(33)},
    {responseRule:'R((a+)+)'}, {callerRule:'1,,2'}, {codeRule:['1','2']}])
    assert.equal(callFilters.safeParse(bad).success, false)
  assert.equal(callFilters.parse({caller:'%a,_!',dtmfSequence:'0*#AD'}).caller, '%a,_!')
})
