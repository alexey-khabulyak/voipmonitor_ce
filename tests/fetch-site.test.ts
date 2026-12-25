import test from 'node:test'
import assert from 'node:assert/strict'
import { foreignFetch } from '../server/utils/fetch-site.ts'

test('the API accepts its own origin, direct navigation and clients without Fetch Metadata only', () => {
  for (const site of ['same-origin', 'none', '', undefined, null]) assert.equal(foreignFetch(site), false)
  for (const site of ['same-site', 'cross-site', 'unknown']) assert.equal(foreignFetch(site), true)
})
