import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveKey, encrypt, decrypt } from '../src/crypto.js'

test('roundtrip, null passthrough, tamper detection', () => {
  const key = deriveKey('secret')
  const blob = encrypt(key, 'hunter2')
  assert.notEqual(blob, encrypt(key, 'hunter2')) // random iv
  assert.equal(decrypt(key, blob), 'hunter2')
  assert.equal(encrypt(key, ''), null)
  assert.equal(decrypt(key, null), null)
  assert.throws(() => decrypt(deriveKey('wrong'), blob))
  const b = Buffer.from(blob, 'base64'); b[b.length - 1] ^= 1
  assert.throws(() => decrypt(key, b.toString('base64')))
})
