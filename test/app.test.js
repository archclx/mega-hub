import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.js'
import { deriveKey } from '../src/crypto.js'
import { openDb } from '../src/db.js'
import { Readable } from 'node:stream'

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
  const page = mk('f2', 'x.html', false, root)
  for (const f of [file, page]) f.download = (o = {}) => Readable.from([Buffer.from('abc').subarray(o.start || 0, o.end == null ? undefined : o.end + 1)])
  file.shareURL = 'https://mega.nz/file/x#y'
  file.rename = async n => { file.name = n }
  file.delete = async permanent => { file.deleted = permanent ? 'forever' : 'bin' }
  docs.mkdir = async name => mk('d2', name, true, docs)
  return { root, trash, files: { root, trash, d1: docs, f1: file, f2: page }, api: { close () {} } }
}

async function start (t, login) {
  const { server } = createApp({ db: openDb(':memory:'), key: deriveKey('k'), login })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  let cookie = ''
  const call = async (method, path, body, { json = true, headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { cookie, ...headers, ...(json && method !== 'GET' ? { 'content-type': 'application/json' } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
    const set = r.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    const text = await r.text()
    let parsed = null; try { parsed = JSON.parse(text) } catch {}
    return { status: r.status, json: parsed, text, headers: r.headers }
  }
  return { call, base, clearCookie: () => { cookie = '' } }
}

test('first-run setup, sign in, sign out', async t => {
  const { call, base, clearCookie } = await start(t, async () => fakeStorage())
  assert.deepEqual((await call('GET', '/api/state')).json, { setup: true, authed: false })
  assert.equal((await call('GET', '/api/accounts')).status, 401)
  assert.equal((await call('POST', '/api/setup', { password: 'short' })).status, 400)
  assert.equal((await call('POST', '/api/setup', { password: 'longenough' })).status, 200)
  assert.deepEqual((await call('GET', '/api/state')).json, { setup: false, authed: true })
  assert.equal((await call('POST', '/api/setup', { password: 'takeover1' })).status, 409) // can't re-run setup
  assert.equal((await call('GET', '/api/accounts')).status, 200)
  assert.equal((await fetch(base + '/')).status, 200) // page itself is public; data is not

  await call('POST', '/api/logout')
  assert.equal((await call('GET', '/api/accounts')).status, 401)
  clearCookie()
  assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401)
  assert.equal((await call('POST', '/api/login', { password: 'longenough' })).status, 200)
  assert.equal((await call('POST', '/api/accounts', {}, { json: false })).status, 415) // no form-post CSRF

  assert.equal((await call('POST', '/api/password', { current: 'wrong', password: 'newpassword' })).status, 401)
  assert.equal((await call('POST', '/api/password', { current: 'longenough', password: 'newpassword' })).status, 200)
  clearCookie()
  assert.equal((await call('POST', '/api/login', { password: 'newpassword' })).status, 200)
})

test('add account signs in first, asks for 2FA, hides proxy creds', async t => {
  const logins = []
  const fake = fakeStorage()
  const { call } = await start(t, async opts => {
    logins.push(opts)
    if (opts.password === 'bad') throw new Error('ENOENT (-9): Object (typically, node or user) not found. Wrong password?')
    if (opts.email.startsWith('tfa') && !opts.code) throw new Error('EMFAREQUIRED (-26): Multi-Factor Authentication Required')
    return fake
  })
  await call('POST', '/api/setup', { password: 'longenough' })

  let r = await call('POST', '/api/accounts', { email: 'm@x.io', password: 'bad' })
  assert.equal(r.status, 422) // not 401: that would look like the hub session expired
  assert.match(r.json.error, /didn’t accept/)
  assert.equal((await call('GET', '/api/accounts')).json.length, 0) // nothing saved

  r = await call('POST', '/api/accounts', { email: 'tfa@x.io', password: 'p' })
  assert.equal(r.json.needs2fa, true)
  assert.equal((await call('POST', '/api/accounts', { email: 'tfa@x.io', password: 'p', code: '123456' })).status, 200)

  assert.equal((await call('POST', '/api/accounts', { email: 'm@x.io', password: 'p', proxy: 'ftp://nope' })).status, 400)
  const { json: { id } } = await call('POST', '/api/accounts', { label: ' Media ', email: 'm@x.io', password: 'secret', proxy: 'socks5h://u:p@h:1080' })
  assert.deepEqual(logins.at(-1), { email: 'm@x.io', password: 'secret', proxy: 'socks5h://u:p@h:1080', code: undefined })

  const accts = (await call('GET', '/api/accounts')).json
  assert.equal(accts[0].label, 'tfa') // label defaults to the email name
  const acct = accts.find(a => a.id === id)
  assert.deepEqual(acct, { id, label: 'Media', email: 'm@x.io', proxy: { scheme: 'socks5h', host: 'h:1080' }, color: null, connected: true })
  assert.ok(!JSON.stringify(accts).includes('u:p'))

  // changing the proxy drops the live session so the next login uses it
  await call('PATCH', `/api/accounts/${id}`, { proxy: '' })
  const after = (await call('GET', '/api/accounts')).json.find(a => a.id === id)
  assert.equal(after.proxy, null)
  assert.equal(after.connected, false)
  assert.equal((await call('GET', `/api/a/${id}/list`)).status, 409)
})

test('file routes', async t => {
  const fake = fakeStorage()
  const { call } = await start(t, async () => fake)
  await call('POST', '/api/setup', { password: 'longenough' })
  const { json: { id } } = await call('POST', '/api/accounts', { email: 'm@x.io', password: 'p' })

  const list = (await call('GET', `/api/a/${id}/list`)).json
  assert.deepEqual(list.items.map(i => [i.name, i.shared]), [['docs', false], ['a.txt', true], ['x.html', false]]) // folders first
  assert.deepEqual(list.path, [{ id: 'root', name: 'Cloud drive' }])
  assert.equal(list.trash, 'trash')

  // preview: allowlisted types inline with ranges; anything else stays a sandboxed download
  const dl = await call('GET', `/api/a/${id}/download?node=f1`)
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream'); assert.match(dl.headers.get('content-disposition'), /^attachment/)
  const pv = await call('GET', `/api/a/${id}/download?node=f1&inline=1`)
  assert.equal(pv.text, 'abc'); assert.match(pv.headers.get('content-type'), /^text\/plain/); assert.match(pv.headers.get('content-security-policy'), /sandbox/)
  const part = await call('GET', `/api/a/${id}/download?node=f1&inline=1`, null, { headers: { range: 'bytes=1-' } })
  assert.equal(part.status, 206); assert.equal(part.text, 'bc'); assert.equal(part.headers.get('content-range'), 'bytes 1-2/3')
  assert.equal((await call('GET', `/api/a/${id}/download?node=f1&inline=1`, null, { headers: { range: 'bytes=-1' } })).text, 'c')
  assert.equal((await call('GET', `/api/a/${id}/download?node=f1&inline=1`, null, { headers: { range: 'bytes=5-' } })).status, 416)
  const html = await call('GET', `/api/a/${id}/download?node=f2&inline=1`)
  assert.equal(html.headers.get('content-type'), 'application/octet-stream'); assert.match(html.headers.get('content-disposition'), /^attachment/)

  assert.equal((await call('GET', `/api/a/${id}/list?folder=f1`)).status, 400)
  assert.equal((await call('GET', `/api/a/${id}/list?folder=nope`)).status, 404)
  assert.equal((await call('POST', `/api/a/${id}/rename`, { node: 'f1', name: 'bad/name' })).status, 400)
  await call('POST', `/api/a/${id}/rename`, { node: 'f1', name: 'b.txt' })
  assert.equal(fake.files.f1.name, 'b.txt')
  assert.equal((await call('POST', `/api/a/${id}/mkdir`, { folder: 'd1', name: 'sub' })).json.name, 'sub')
  assert.equal((await call('POST', `/api/a/${id}/delete`, { node: 'root' })).status, 400)
  await call('POST', `/api/a/${id}/delete`, { node: 'f1' })
  assert.equal(fake.files.f1.deleted, 'bin')
  await call('POST', `/api/a/${id}/delete`, { node: 'f1', permanent: true })
  assert.equal(fake.files.f1.deleted, 'forever')
})

test('saved MEGA session resumes after restart instead of logging in again', async t => {
  const db = openDb(':memory:'), key = deriveKey('k')
  let logins = 0, resumes = 0, resumeError = null
  const fake = () => Object.assign(fakeStorage(), { sid: 'sid1', toJSON: () => ({ key: 'K', sid: 'sid1', name: 'n', user: 'u', options: { email: 'm@x.io', fetch () {} } }) })
  const login = async () => { logins++; return fake() }
  const resume = async ({ session }) => { resumes++; assert.deepEqual(JSON.parse(session), { key: 'K', sid: 'sid1', name: 'n', user: 'u' }); if (resumeError) throw resumeError; return fake() }
  // add an account through the first instance's API
  const first = createApp({ db, key, login, resume })
  await new Promise(r => first.server.listen(0, '127.0.0.1', r)); t.after(() => first.server.close())
  const base = `http://127.0.0.1:${first.server.address().port}`
  const j = { 'content-type': 'application/json' }
  let r = await fetch(base + '/api/setup', { method: 'POST', headers: j, body: JSON.stringify({ password: 'longenough' }) })
  const cookie = r.headers.get('set-cookie').split(';')[0]
  r = await fetch(base + '/api/accounts', { method: 'POST', headers: { ...j, cookie }, body: JSON.stringify({ email: 'm@x.io', password: 'p' }) })
  assert.equal(r.status, 200); assert.equal(logins, 1)
  const stored = db.prepare('select session from accounts').get().session
  assert.ok(stored && !stored.includes('sid1'), 'session is stored encrypted')

  // restart: resumes, no new login
  const second = createApp({ db, key, login, resume })
  assert.equal(await second.sessions.get('1').then(() => 'ok'), 'ok')
  assert.equal(resumes, 1); assert.equal(logins, 1)

  // network trouble during resume must not fall back to a password login
  resumeError = new Error('connect ETIMEDOUT')
  const third = createApp({ db, key, login, resume })
  await assert.rejects(third.sessions.get('1'))
  assert.equal(logins, 1)

  // a dead session does
  resumeError = new Error('ESID (-15): Invalid or expired user session, please relogin')
  const fourth = createApp({ db, key, login, resume })
  await fourth.sessions.get('1')
  assert.equal(logins, 2)
})

test('icons, manifest and robots.txt are public with the right types', async t => {
  const { base } = await start(t, async () => fakeStorage())
  for (const [path, type] of [['/robots.txt', 'text/plain; charset=utf-8'], ['/favicon.ico', 'image/x-icon'], ['/apple-touch-icon.png', 'image/png'], ['/manifest.webmanifest', 'application/manifest+json']]) {
    const r = await fetch(base + path)
    assert.equal(r.status, 200, path)
    assert.equal(r.headers.get('content-type'), type, path)
  }
  assert.match(await (await fetch(base + '/robots.txt')).text(), /Disallow: \/$/m)
  for (const { src } of (await (await fetch(base + '/manifest.webmanifest')).json()).icons) assert.equal((await fetch(base + src)).status, 200, src)
})
