import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createApp } from '../src/app.js'
import { deriveKey } from '../src/crypto.js'
import { openDb } from '../src/db.js'

function fakeStorage () {
  const files = {}
  const mk = (nodeId, name, parent, data) => {
    const f = files[nodeId] = { nodeId, name, parent, directory: data == null, children: data == null ? [] : undefined, size: data?.length || 0, timestamp: 1700000000 }
    f.download = ({ start, end }) => Readable.from([data.subarray(start, end + 1)])
    f.moveTo = async to => { f.parent.children = f.parent.children.filter(c => c !== f); f.parent = to; to.children.push(f) }
    f.delete = async () => { throw new Error('agents must never reach delete') }
    f.upload = ({ name }, buf) => ({ complete: Promise.resolve().then(() => mk('up', name, f, buf)) })
    parent?.children.push(f)
    return f
  }
  const root = mk('root', 'Cloud Drive'), trash = mk('trash', 'Rubbish')
  const docs = mk('d1', 'docs', root)
  mk('f1', 'Notes.txt', docs, Buffer.from('a'.repeat(99_998) + '€uro')) // the euro sign straddles the read limit
  mk('f2', 'pic.png', root, Buffer.from([1, 0, 2]))
  mk('f3', 'old notes.txt', trash, Buffer.from('x'))
  return { root, trash, files, getAccountInfo: async () => ({ spaceUsed: 1, spaceTotal: 2 }), api: { close () {} } }
}

async function start (t) {
  const fake = fakeStorage()
  const { server } = createApp({ db: openDb(':memory:'), key: deriveKey('k'), login: async () => fake })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  let cookie = ''
  const hub = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie
    return { status: r.status, json: await r.json() }
  }
  await hub('POST', '/api/setup', { password: 'longenough' })
  await hub('POST', '/api/accounts', { email: 'm@x.io', password: 'secret', proxy: 'socks5h://u:p@h:1080' })
  const rpc = (token, body, headers = {}) => fetch(base + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) })
  // older clients may get their answer as a one-event stream
  const read = async r => JSON.parse((await r.text()).replace(/^[\s\S]*?data: /, ''))
  const use = async (token, name, args = {}) => {
    const { result } = await read(await rpc(token, { method: 'tools/call', params: { name, arguments: args } }, { 'mcp-protocol-version': '2025-11-25' }))
    const text = result.content[0].text
    return result.isError ? { error: text } : JSON.parse(text)
  }
  return { base, hub, rpc, read, use, fake }
}

const list = { method: 'tools/list', params: {} }

test('mcp is off until a token exists, and only the current token works', async t => {
  const { base, hub, rpc } = await start(t)
  assert.deepEqual((await hub('GET', '/api/mcp')).json, { enabled: false })
  assert.equal((await rpc('', list)).status, 401)
  assert.equal((await rpc('undefined', list)).status, 401)
  assert.equal((await fetch(base + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' } })).status, 401) // needs the hub sign-in

  const first = (await hub('POST', '/api/mcp')).json.token
  assert.equal((await rpc(first, list)).status, 200)
  assert.equal((await rpc(first, list, { origin: 'http://evil.example' })).status, 403)
  assert.equal((await fetch(base + '/api/accounts', { headers: { authorization: `Bearer ${first}` } })).status, 401) // the token opens /mcp only

  const second = (await hub('POST', '/api/mcp')).json.token
  assert.equal((await rpc(first, list)).status, 401)
  assert.equal((await rpc(second, list)).status, 200)
  await hub('DELETE', '/api/mcp')
  assert.equal((await rpc(second, list)).status, 401)
})

test('mcp answers both the current protocol and older clients', async t => {
  const { hub, rpc, read } = await start(t)
  const { token } = (await hub('POST', '/api/mcp')).json
  const old = await read(await rpc(token, { method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } }))
  assert.equal(old.result.protocolVersion, '2025-11-25')
  assert.equal(old.result.serverInfo.name, 'mega-hub')
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  const now = await read(await rpc(token, { method: 'tools/list', params: { _meta } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' }))
  assert.deepEqual(now.result.tools.map(t => t.name).sort(), ['create_folder', 'list_accounts', 'list_folder', 'move', 'move_to_bin', 'read_text_file', 'rename', 'search_files', 'write_text_file'])
})

test('mcp tools browse, read and organise without deleting for good', async t => {
  const { hub, use, fake } = await start(t)
  const { token } = (await hub('POST', '/api/mcp')).json
  const call = (name, args) => use(token, name, args)

  // no email, password or proxy
  assert.deepEqual(await call('list_accounts'), [{ id: 1, label: 'm', connected: true, used: 1, total: 2 }])
  const top = await call('list_folder', { account: 1 })
  assert.deepEqual(top.items.map(i => [i.name, i.type]), [['docs', 'folder'], ['pic.png', 'file']])
  assert.equal(top.bin, 'trash')
  const found = await call('search_files', { query: 'NOTES' })
  assert.deepEqual(found.items.map(i => i.path), ['/docs/Notes.txt']) // not the one in the bin

  const a = await call('read_text_file', { account: 1, file: 'f1' })
  const b = await call('read_text_file', { account: 1, file: 'f1', offset: a.nextOffset })
  assert.equal(a.text + b.text, 'a'.repeat(99_998) + '€uro')
  assert.equal(b.nextOffset, undefined)
  assert.match((await call('read_text_file', { account: 1, file: 'f2' })).error, /not a text file/)

  assert.equal((await call('write_text_file', { account: 1, folder: 'd1', name: 'new.md', content: 'héllo' })).size, 6)
  assert.match((await call('write_text_file', { account: 1, folder: 'd1', name: 'new.md', content: 'again' })).error, /already exists/)

  await call('move_to_bin', { account: 1, id: 'f2' })
  assert.equal(fake.files.f2.parent, fake.trash)
  assert.deepEqual(await call('move_to_bin', { account: 1, id: 'f2' }), { ok: true }) // already there: still not gone
  await call('move', { account: 1, id: 'f2' })
  assert.equal(fake.files.f2.parent, fake.root)

  assert.match((await call('move', { account: 1, id: 'root', folder: 'd1' })).error, /cannot move/)
  assert.ok((await call('move_to_bin', { account: 1, id: '' })).error)
  assert.ok((await call('list_folder', { account: '1/../2' })).error)
  assert.match((await call('list_folder', { account: 9 })).error, /not connected/)
})
