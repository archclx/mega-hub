import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.js'
import { deriveKey } from '../src/crypto.js'
import { openDb } from '../src/db.js'

function fakeStorage () {
  const mk = (nodeId, name, directory, parent) => {
    const f = { nodeId, name, directory, parent, children: directory ? [] : undefined, size: 3 }
    if (parent) parent.children.push(f)
    return f
  }
  const root = mk('root', 'Cloud Drive', true)
  const trash = mk('trash', 'Rubbish', true)
  const docs = mk('d1', 'docs', true, root)
  const file = mk('f1', 'a.txt', false, root)
  file.rename = async n => { file.name = n }
  file.delete = async () => { file.deleted = true }
  docs.mkdir = async name => mk('d2', name, true, docs)
  return { root, trash, files: { root, trash, d1: docs, f1: file }, api: { close () {} } }
}

test('auth, accounts, proxy handoff, file routes', async t => {
  const logins = []
  const fake = fakeStorage()
  const { server } = createApp({
    db: openDb(':memory:'),
    key: deriveKey('k'),
    adminPassword: 'pw',
    login: async opts => { logins.push(opts); return fake }
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const auth = { authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') }
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: r.status, json: await r.json() }
  }

  assert.equal((await fetch(base + '/api/accounts')).status, 401)
  assert.equal((await fetch(base + '/', { headers: { authorization: 'Basic ' + Buffer.from('admin:nope').toString('base64') } })).status, 401)

  assert.equal((await call('POST', '/api/accounts', { label: 'x' })).status, 400)
  const { json: { id } } = await call('POST', '/api/accounts', { label: 'Media', email: 'm@x.io', password: 'secret', proxy: 'socks5h://u:p@h:1080' })
  let [acct] = (await call('GET', '/api/accounts')).json
  assert.deepEqual(acct, { id, label: 'Media', email: 'm@x.io', hasProxy: true, connected: false })
  assert.equal(acct.password, undefined)

  assert.equal((await call('GET', `/api/a/${id}/list`)).status, 409)
  await call('POST', `/api/accounts/${id}/connect`, { code: '123456' })
  assert.deepEqual(logins[0], { email: 'm@x.io', password: 'secret', proxy: 'socks5h://u:p@h:1080', code: '123456' })

  const list = (await call('GET', `/api/a/${id}/list`)).json
  assert.deepEqual(list.items.map(i => i.name), ['docs', 'a.txt']) // folders first
  assert.deepEqual(list.path, [{ id: 'root', name: 'Cloud Drive' }])

  assert.equal((await call('GET', `/api/a/${id}/list?folder=f1`)).status, 400)
  assert.equal((await call('GET', `/api/a/${id}/list?folder=nope`)).status, 404)
  assert.equal((await call('POST', `/api/a/${id}/rename`, { node: 'f1', name: 'bad/name' })).status, 400)
  await call('POST', `/api/a/${id}/rename`, { node: 'f1', name: 'b.txt' })
  assert.equal(fake.files.f1.name, 'b.txt')
  assert.equal((await call('POST', `/api/a/${id}/mkdir`, { folder: 'd1', name: 'sub' })).json.name, 'sub')
  assert.equal((await call('POST', `/api/a/${id}/delete`, { node: 'root' })).status, 400)
  await call('POST', `/api/a/${id}/delete`, { node: 'f1' })
  assert.ok(fake.files.f1.deleted)

  // changing the proxy drops the live session so the next login uses it
  await call('PATCH', `/api/accounts/${id}`, { proxy: '' })
  ;[acct] = (await call('GET', '/api/accounts')).json
  assert.equal(acct.hasProxy, false)
  assert.equal(acct.connected, false)
})
