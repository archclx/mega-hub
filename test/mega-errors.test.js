import { test } from 'node:test'
import assert from 'node:assert/strict'
import { friendlyError } from '../src/mega.js'

test('friendly MEGA errors', () => {
  assert.equal(friendlyError(new Error('EMFAREQUIRED (-26): x')).needs2fa, true)
  assert.match(friendlyError(new Error('connect ECONNREFUSED 1.2.3.4:1'), true).error, /through the proxy/)
  assert.doesNotMatch(friendlyError(new Error('connect ECONNREFUSED 1.2.3.4:1'), false).error, /proxy/)
  assert.equal(friendlyError(new Error('weird')).status, 502)
})
