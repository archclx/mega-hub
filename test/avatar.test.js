import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'
import { avatarSvg, MOODS } from '../src/avatar.js'
import { deriveKey } from '../src/crypto.js'
import { openDb } from '../src/db.js'

test('avatar: deterministic per seed, every mood renders differently', () => {
  assert.equal(avatarSvg('a@b.c'), avatarSvg('a@b.c'))
  assert.notEqual(avatarSvg('a@b.c'), avatarSvg('x@y.z'))
  const outs = Object.keys(MOODS).map(m => avatarSvg('a@b.c', m))
  assert.equal(new Set(outs).size, outs.length)
  assert.ok(outs.every(s => s.startsWith('<svg')))
})

test('db migrates a v0.1 accounts table', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'hub-')), 'old.db')
  const old = new DatabaseSync(path)
  old.exec('create table accounts (id integer primary key, label text not null, email text not null, password text not null, proxy text)')
  old.prepare("insert into accounts (label, email, password) values ('Old', 'o@x.io', 'blob')").run()
  old.close()
  const db = openDb(path)
  assert.deepEqual({ ...db.prepare('select label, color, seed from accounts').get() }, { label: 'Old', color: null, seed: null })
  openDb(path) // second open must not re-add columns
})

test('avatar route and account look', async t => {
  const fake = { root: { children: [] }, trash: {}, files: {}, api: { close () {} } }
  const { server } = createApp({ db: openDb(':memory:'), key: deriveKey('k'), login: async () => fake })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  let cookie = ''
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
    return r
  }
  assert.equal((await call('GET', '/api/avatar?seed=x')).status, 401)
  await call('POST', '/api/setup', { password: 'longenough' })
  const r = await call('GET', '/api/avatar?seed=x&mood=dead')
  assert.equal(r.headers.get('content-type'), 'image/svg+xml')
  assert.match(await r.text(), /^<svg/)
  assert.equal((await call('GET', '/api/avatar?seed=x&mood=evil')).status, 400)

  assert.equal((await call('POST', '/api/accounts', { email: 'm@x.io', password: 'p', color: 'red' })).status, 400)
  assert.equal((await call('POST', '/api/accounts', { email: 'm@x.io', password: 'p', seed: 'x'.repeat(65) })).status, 400)
  const { id } = await (await call('POST', '/api/accounts', { email: 'm@x.io', password: 'p', color: '#0ea5e9', seed: 'k3x9' })).json()
  let [a] = await (await call('GET', '/api/accounts')).json()
  assert.deepEqual([a.color, a.seed], ['#0ea5e9', 'k3x9'])
  await call('PATCH', `/api/accounts/${id}`, { color: '#e11d48', seed: 'zz' })
  ;[a] = await (await call('GET', '/api/accounts')).json()
  assert.deepEqual([a.color, a.seed], ['#e11d48', 'zz'])
})
