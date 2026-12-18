import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { encrypt, decrypt } from './crypto.js'
import { login as megaLogin, egressIp, toItem } from './mega.js'

const INDEX = new URL('../public/index.html', import.meta.url)
const sha = s => createHash('sha256').update(s).digest()

class HttpError extends Error {
  constructor (status, msg) { super(msg); this.status = status }
}

export function createApp ({ db, key, adminPassword, login = megaLogin }) {
  const sessions = new Map() // accountId -> Promise<Storage>
  const routes = []
  const route = (method, path, fn) => routes.push([method, new RegExp(`^${path}$`), fn])

  const row = id => {
    const r = db.prepare('select * from accounts where id = ?').get(Number(id))
    if (!r) throw new HttpError(404, 'account not found')
    return r
  }

  const drop = id => {
    const p = sessions.get(String(id))
    sessions.delete(String(id))
    // stop the keepalive poller without logging the session out
    p?.then(s => s.api.close(), () => {})
  }

  const connect = (id, code) => {
    id = String(id)
    if (!sessions.has(id)) {
      const r = row(id)
      const p = login({ email: r.email, password: decrypt(key, r.password), proxy: decrypt(key, r.proxy), code })
      p.catch(() => sessions.delete(id))
      sessions.set(id, p)
    }
    return sessions.get(id)
  }

  const storage = async id => {
    if (!sessions.has(String(id))) throw new HttpError(409, 'account not connected')
    return sessions.get(String(id))
  }

  const node = (s, id, { dir } = {}) => {
    const f = id ? s.files[id] : s.root
    if (!f) throw new HttpError(404, 'node not found')
    if (dir && !f.directory) throw new HttpError(400, 'not a folder')
    return f
  }

  const name = n => {
    if (typeof n !== 'string' || !n.trim() || n.includes('/')) throw new HttpError(400, 'invalid name')
    return n.trim()
  }

  // --- accounts ---
  route('GET', '/api/accounts', () =>
    db.prepare('select id, label, email, proxy is not null as hasProxy from accounts order by id').all()
      .map(a => ({ ...a, hasProxy: !!a.hasProxy, connected: sessions.has(String(a.id)) })))

  route('POST', '/api/accounts', ({ body }) => {
    const { label, email, password, proxy } = body
    if (!label || !email || !password) throw new HttpError(400, 'label, email and password are required')
    const r = db.prepare('insert into accounts (label, email, password, proxy) values (?, ?, ?, ?)')
      .run(label, email, encrypt(key, password), encrypt(key, proxy || null))
    return { id: Number(r.lastInsertRowid) }
  })

  route('PATCH', '/api/accounts/(\\d+)', ({ params: [id], body }) => {
    row(id)
    if (body.label) db.prepare('update accounts set label = ? where id = ?').run(body.label, id)
    if (body.password) db.prepare('update accounts set password = ? where id = ?').run(encrypt(key, body.password), id)
    // '' clears the proxy, undefined leaves it alone
    if (body.proxy !== undefined) db.prepare('update accounts set proxy = ? where id = ?').run(encrypt(key, body.proxy || null), id)
    if (body.password || body.proxy !== undefined) drop(id)
    return { ok: true }
  })

  route('DELETE', '/api/accounts/(\\d+)', ({ params: [id] }) => {
    drop(id)
    db.prepare('delete from accounts where id = ?').run(id)
    return { ok: true }
  })

  route('POST', '/api/accounts/(\\d+)/connect', async ({ params: [id], body }) => {
    drop(id)
    await connect(id, body.code)
    return { ok: true }
  })

  route('POST', '/api/accounts/(\\d+)/disconnect', ({ params: [id] }) => { drop(id); return { ok: true } })

  route('GET', '/api/accounts/(\\d+)/egress', async ({ params: [id] }) =>
    ({ ip: await egressIp(decrypt(key, row(id).proxy)) }))

  // --- files ---
  route('GET', '/api/a/(\\d+)/quota', async ({ params: [id] }) => {
    const i = await (await storage(id)).getAccountInfo()
    return { used: i.spaceUsed, total: i.spaceTotal }
  })

  route('GET', '/api/a/(\\d+)/list', async ({ params: [id], query }) => {
    const s = await storage(id)
    const folder = node(s, query.get('folder'), { dir: true })
    const path = []
    for (let f = folder; f; f = f.parent) path.unshift({ id: f.nodeId, name: f === s.root ? 'Cloud Drive' : f === s.trash ? 'Rubbish Bin' : f.name })
    const items = (folder.children || []).map(toItem)
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name))
    return { folder: folder.nodeId, path, items, trash: s.trash?.nodeId }
  })

  route('GET', '/api/a/(\\d+)/folders', async ({ params: [id] }) => {
    const s = await storage(id)
    const out = []
    const walk = (f, prefix) => {
      out.push({ id: f.nodeId, path: prefix })
      for (const c of f.children || []) if (c.directory) walk(c, `${prefix}${c.name}/`)
    }
    walk(s.root, '/')
    return out
  })

  route('PUT', '/api/a/(\\d+)/upload', async ({ params: [id], query, req }) => {
    const s = await storage(id)
    const folder = node(s, query.get('folder'), { dir: true })
    const size = Number(req.headers['content-length'])
    if (!Number.isFinite(size)) throw new HttpError(411, 'content-length required')
    const up = folder.upload({ name: name(query.get('name')), size })
    req.on('close', () => { if (!req.complete) up.destroy(new Error('client aborted upload')) })
    req.pipe(up)
    return toItem(await up.complete)
  })

  route('GET', '/api/a/(\\d+)/download', async ({ params: [id], query, res }) => {
    const f = node(await storage(id), query.get('node'))
    if (f.directory) throw new HttpError(400, 'cannot download a folder')
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': f.size,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`
    })
    const dl = f.download()
    dl.on('error', e => res.destroy(e))
    res.on('close', () => dl.destroy())
    dl.pipe(res)
  })

  route('POST', '/api/a/(\\d+)/mkdir', async ({ params: [id], body }) =>
    toItem(await node(await storage(id), body.folder, { dir: true }).mkdir(name(body.name))))

  route('POST', '/api/a/(\\d+)/rename', async ({ params: [id], body }) => {
    await node(await storage(id), body.node).rename(name(body.name))
    return { ok: true }
  })

  route('POST', '/api/a/(\\d+)/move', async ({ params: [id], body }) => {
    const s = await storage(id)
    await node(s, body.node).moveTo(node(s, body.target, { dir: true }))
    return { ok: true }
  })

  // moves to Rubbish Bin; deleting from inside the bin is permanent (megajs default)
  route('POST', '/api/a/(\\d+)/delete', async ({ params: [id], body }) => {
    const s = await storage(id)
    const f = node(s, body.node)
    if (f === s.root || f === s.trash) throw new HttpError(400, 'cannot delete root')
    await f.delete()
    return { ok: true }
  })

  route('POST', '/api/a/(\\d+)/link', async ({ params: [id], body }) =>
    ({ url: await node(await storage(id), body.node).link() }))

  route('POST', '/api/a/(\\d+)/unlink', async ({ params: [id], body }) => {
    await node(await storage(id), body.node).unshare()
    return { ok: true }
  })

  // --- http plumbing ---
  const expected = sha(`admin:${adminPassword}`)
  const authed = req => {
    const m = /^Basic (.+)$/.exec(req.headers.authorization || '')
    return !!m && timingSafeEqual(sha(Buffer.from(m[1], 'base64').toString()), expected)
  }

  const readJson = req => new Promise((resolve, reject) => {
    let s = ''
    req.on('data', d => {
      s += d
      if (s.length > 65536) reject(new HttpError(413, 'body too large'))
    })
    req.on('end', () => {
      try { resolve(s ? JSON.parse(s) : {}) } catch { reject(new HttpError(400, 'invalid json')) }
    })
    req.on('error', reject)
  })

  const server = http.createServer(async (req, res) => {
    if (!authed(req)) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="mega-hub"' })
      return res.end()
    }
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(readFileSync(INDEX))
    }
    try {
      for (const [method, re, fn] of routes) {
        const m = re.exec(url.pathname)
        if (!m || method !== req.method) continue
        const body = ['POST', 'PATCH'].includes(method) ? await readJson(req) : {}
        const out = await fn({ params: m.slice(1), query: url.searchParams, body, req, res })
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(out ?? {}))
        }
        return
      }
      throw new HttpError(404, 'not found')
    } catch (e) {
      if (res.headersSent) return res.destroy()
      res.writeHead(e.status || 502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: e.message || String(e) }))
    }
  })

  return { server, sessions }
}
