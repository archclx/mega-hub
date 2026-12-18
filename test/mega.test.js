import { test } from 'node:test'
import assert from 'node:assert/strict'
import { login } from '../src/mega.js'

// nothing listens on port 1: if login traffic really goes through the proxy it must fail with ECONNREFUSED to 127.0.0.1:1
test('megajs login is routed through the socks proxy', async () => {
  await assert.rejects(
    login({ email: 'a@b.c', password: 'x', proxy: 'socks5h://127.0.0.1:1' }),
    e => /ECONNREFUSED/.test(e.message + e.code + e.cause?.code)
  )
})

test('egress check uses the same proxied path', async () => {
  const { egressIp } = await import('../src/mega.js')
  await assert.rejects(egressIp('socks5h://127.0.0.1:1'), e => /ECONNREFUSED/.test(e.message + e.code + e.cause?.code))
  await assert.rejects(egressIp('http://127.0.0.1:1'), e => /ECONNREFUSED/.test(e.message + e.code + e.cause?.code))
})
