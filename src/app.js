import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { encrypt, decrypt } from './crypto.js'
import { login as megaLogin, resume as megaResume, sessionOf, egressIp, toItem, friendlyError } from './mega.js'
import { avatarSvg, MOODS } from './avatar.js'
import { createMcp } from './mcp.js'

const INDEX = new URL('../public/index.html', import.meta.url)
const INLINE = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8' }
// fixed allowlist: no path from the URL ever reaches the filesystem
const pub = f => new URL(`../public/${f}`, import.meta.url)
const ASSETS = {
  '/assets/tactile.js': ['text/javascript; charset=utf-8', pub('assets/tactile.js')],
  '/assets/tokens.css': ['text/css; charset=utf-8', pub('assets/tokens.css')],
  '/robots.txt': ['text/plain; charset=utf-8', pub('robots.txt')],
  '/manifest.webmanifest': ['application/manifest+json', pub('manifest.webmanifest')],
  '/favicon.ico': ['image/x-icon', pub('favicon.ico')],
  '/apple-touch-icon.png': ['image/png', pub('apple-touch-icon.png')],
  '/icon-192.png': ['image/png', pub('icon-192.png')],
  '/icon-512.png': ['image/png', pub('icon-512.png')]
}

const hashPassword = (pw, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`
const checkPassword = (pw, stored) => {
  const [salt, hash] = stored.split(':')
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(pw, salt, 32))
}
const sha256 = s => createHash('sha256').update(s).digest()
const HEX = /^#[0-9a-f]{6}$/i
const look = body => {
  if (body.color != null && !HEX.test(body.color)) throw new HttpError(400, 'Colour must be a hex value like #ff8a1f.')
}
const cookieToken = req => /(?:^|;\s*)hub=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1]

class HttpError extends Error {
  constructor (status, msg, extra) { super(msg); this.status = status; this.extra = extra }
}

export function createApp ({ db, key, login = megaLogin, resume = megaResume }) {
  const tokens = new Set() // browser sessions; in memory, so a restart signs you out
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
      const proxy = decrypt(key, r.proxy)
      const p = (async () => {
        if (r.session) {
          try { return await resume({ session: decrypt(key, r.session), email: r.email, proxy }) } catch (e) {
            // only a dead session earns a fresh password login; network trouble must not trigger one
            if (!/ESID|EACCESS|ENOENT|EKEY/.test(String(e?.message))) throw e
            db.prepare('update accounts set session = null where id = ?').run(id)
          }
        }
        return keep(id, await login({ email: r.email, password: decrypt(key, r.password), proxy, code }))
      })().catch(e => {
        sessions.delete(id)
        const f = friendlyError(e, !!proxy)
        throw new HttpError(f.status, f.error, { needs2fa: f.needs2fa })
      })
      p.catch(() => {})
      sessions.set(id, p)
    }
    return sessions.get(id)
  }

  const keep = (id, s) => { db.prepare('update accounts set session = ? where id = ?').run(encrypt(key, sessionOf(s)), id); return s }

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
  // proxy credentials never leave the server; the UI only gets scheme and host
  const proxyLabel = blob => {
    const raw = decrypt(key, blob)
    if (!raw) return null
    try { const u = new URL(raw); return { scheme: u.protocol.slice(0, -1), host: u.host } } catch { return { scheme: 'proxy', host: '?' } }
  }
  route('GET', '/api/accounts', () =>
    db.prepare('select id, label, email, proxy, color from accounts order by id').all()
      .map(a => ({ id: a.id, label: a.label, email: a.email, proxy: proxyLabel(a.proxy), color: a.color, connected: sessions.has(String(a.id)) })))

  // signs in before saving, so a typo never lands in the account list
  route('POST', '/api/accounts', async ({ body }) => {
    const { email, password, code } = body
    const proxy = body.proxy?.trim() || null
    const label = body.label?.trim() || email?.split('@')[0]
    if (!email || !password) throw new HttpError(400, 'Enter the account’s email and password.')
    look(body)
    if (proxy && !/^(https?|socks5h?|socks4a?):\/\/[^\s]+$/.test(proxy)) throw new HttpError(400, 'Proxy must look like socks5h://user:pass@host:1080 or http://host:8080.')
    let s
    try { s = await login({ email, password, proxy, code }) } catch (e) {
      const f = friendlyError(e, !!proxy)
      throw new HttpError(f.status, f.error, { needs2fa: f.needs2fa })
    }
    const r = db.prepare('insert into accounts (label, email, password, proxy, color) values (?, ?, ?, ?, ?)')
      .run(label, email, encrypt(key, password), encrypt(key, proxy), body.color || null)
    const id = String(r.lastInsertRowid)
    sessions.set(id, Promise.resolve(keep(id, s)))
    return { id: Number(id) }
  })

  route('PATCH', '/api/accounts/(\\d+)', ({ params: [id], body }) => {
    row(id)
    if (body.proxy && !/^(https?|socks5h?|socks4a?):\/\/[^\s]+$/.test(body.proxy.trim())) throw new HttpError(400, 'Proxy must look like socks5h://user:pass@host:1080 or http://host:8080.')
    look(body)
    if (body.color) db.prepare('update accounts set color = ? where id = ?').run(body.color, id)
    if (body.label?.trim()) db.prepare('update accounts set label = ? where id = ?').run(body.label.trim(), id)
    // a new password means the old session may be gone; next connect logs in fresh
    if (body.password) db.prepare('update accounts set password = ?, session = null where id = ?').run(encrypt(key, body.password), id)
    // '' clears the proxy, undefined leaves it alone
    if (body.proxy !== undefined) db.prepare('update accounts set proxy = ? where id = ?').run(encrypt(key, body.proxy?.trim() || null), id)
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
    for (let f = folder; f; f = f.parent) path.unshift({ id: f.nodeId, name: f === s.root ? 'Cloud drive' : f === s.trash ? 'Rubbish bin' : f.name })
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

  route('GET', '/api/a/(\\d+)/download', async ({ params: [id], query, req, res }) => {
    const f = node(await storage(id), query.get('node'))
    if (f.directory) throw new HttpError(400, 'cannot download a folder')
    // inline only for types a browser can't run as script on our origin (no html/svg)
    const type = query.get('inline') === '1' && INLINE[f.name.split('.').pop().toLowerCase()]
    const range = type && f.size > 0 && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
    let start = 0, end = f.size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])) }
      else start = Math.max(0, f.size - Number(range[2]))
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${f.size}` }); return res.end() }
    }
    res.writeHead(range && (range[1] || range[2]) ? 206 : 200, {
      'content-type': type || 'application/octet-stream',
      'content-length': f.size ? end - start + 1 : 0,
      'content-disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'x-content-type-options': 'nosniff',
      ...(type && { 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' }),
      ...(type && type !== 'application/pdf' && { 'content-security-policy': "sandbox; default-src 'none'" }), // chrome's pdf viewer refuses sandbox
      ...(range && (range[1] || range[2]) && { 'content-range': `bytes ${start}-${end}/${f.size}` })
    })
    if (!f.size) return res.end()
    const dl = f.download(start || end < f.size - 1 ? { start, end } : undefined)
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
    const f = node(s, body.node)
    if (f === s.root || f === s.trash) throw new HttpError(400, 'cannot move root')
    await f.moveTo(node(s, body.target, { dir: true }))
    return { ok: true }
  })

  // moves to Rubbish Bin unless permanent: true (megajs also deletes for good when the parent is the bin)
  route('POST', '/api/a/(\\d+)/delete', async ({ params: [id], body }) => {
    const s = await storage(id)
    const f = node(s, body.node)
    if (f === s.root || f === s.trash) throw new HttpError(400, 'cannot delete root')
    await f.delete(body.permanent === true ? true : undefined)
    return { ok: true }
  })

  route('POST', '/api/a/(\\d+)/link', async ({ params: [id], body }) => {
    const f = node(await storage(id), body.node)
    // megajs already knows existing links (with key) from login; skip the MEGA round-trip
    if (!f.shareURL?.includes('#')) f.shareURL = await f.link()
    return { url: f.shareURL }
  })

  route('POST', '/api/a/(\\d+)/unlink', async ({ params: [id], body }) => {
    const f = node(await storage(id), body.node)
    await f.unshare()
    delete f.shareURL // or the next copy would hand back the dead link
    return { ok: true }
  })

  // deterministic per label + mood, so the browser can cache it
  route('GET', '/api/avatar', ({ query, res }) => {
    const seed = query.get('seed') || ''
    const mood = query.get('mood') || 'smile'
    if (seed.length > 254 || !MOODS[mood]) throw new HttpError(400, 'bad avatar request')
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" })
    res.end(avatarSvg(seed, mood))
  })

  // --- admin auth ---
  const stored = () => db.prepare("select value from settings where key = 'admin'").get()?.value
  const signIn = res => {
    const t = randomBytes(32).toString('hex')
    tokens.add(t)
    res.setHeader('set-cookie', `hub=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`)
  }

  route('POST', '/api/setup', ({ body, res }) => {
    if (stored()) throw new HttpError(409, 'Already set up. Sign in instead.')
    if (typeof body.password !== 'string' || body.password.length < 8) throw new HttpError(400, 'Use at least 8 characters.')
    db.prepare("insert into settings (key, value) values ('admin', ?)").run(hashPassword(body.password))
    signIn(res)
    return { ok: true }
  })

  route('POST', '/api/login', async ({ body, res }) => {
    const h = stored()
    if (!h) throw new HttpError(409, 'Set a password first.')
    if (typeof body.password !== 'string' || !checkPassword(body.password, h)) {
      await new Promise(r => setTimeout(r, 400)) // slow down guessing
      throw new HttpError(401, 'Wrong password.')
    }
    signIn(res)
    return { ok: true }
  })

  route('POST', '/api/logout', ({ req, res }) => {
    tokens.delete(cookieToken(req))
    res.setHeader('set-cookie', 'hub=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
    return { ok: true }
  })

  route('POST', '/api/password', ({ body }) => {
    const h = stored()
    if (typeof body.current !== 'string' || !checkPassword(body.current, h)) throw new HttpError(401, 'Current password is wrong.')
    if (typeof body.password !== 'string' || body.password.length < 8) throw new HttpError(400, 'Use at least 8 characters.')
    db.prepare("update settings set value = ? where key = 'admin'").run(hashPassword(body.password))
    return { ok: true }
  })

  // --- MCP: agents sign in with their own token; only its hash is stored, and no token means the endpoint is off ---
  const mcpHash = () => db.prepare("select value from settings where key = 'mcp'").get()?.value
  route('GET', '/api/mcp', () => ({ enabled: !!mcpHash() }))
  route('POST', '/api/mcp', () => {
    const token = 'mhub_' + randomBytes(32).toString('hex')
    db.prepare("insert or replace into settings (key, value) values ('mcp', ?)").run(sha256(token).toString('hex'))
    return { token }
  })
  route('DELETE', '/api/mcp', () => { db.prepare("delete from settings where key = 'mcp'").run(); return { ok: true } })

  const PUBLIC = new Set(['/api/state', '/api/setup', '/api/login'])
  route('GET', '/api/state', ({ req }) => ({ setup: !stored(), authed: tokens.has(cookieToken(req)) }))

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

  const invoke = async (method, path, ctx = {}) => {
    for (const [m, re, fn] of routes) {
      const match = m === method && re.exec(path)
      if (match) return fn({ params: match.slice(1), ...ctx })
    }
    throw new HttpError(404, 'not found')
  }

  const mcp = createMcp({ api: invoke, storage, node, name })
  const serveMcp = async (req, res) => {
    // agents aren't browsers; refusing every Origin keeps web pages (DNS rebinding included) out
    if (req.headers.origin) throw new HttpError(403, 'Browsers can’t use this endpoint.')
    const hash = mcpHash()
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1]
    if (!hash || !token || !timingSafeEqual(sha256(token), Buffer.from(hash, 'hex'))) {
      res.setHeader('www-authenticate', 'Bearer')
      throw new HttpError(401, 'Create an MCP token in the hub settings and send it as a Bearer token.')
    }
    return mcp(req, res)
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' })
      return res.end(readFileSync(INDEX))
    }
    if (req.method === 'GET' && ASSETS[url.pathname]) {
      const [type, file] = ASSETS[url.pathname]
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' })
      return res.end(readFileSync(file))
    }
    try {
      if (url.pathname === '/mcp') return await serveMcp(req, res)
      if (!PUBLIC.has(url.pathname) && !tokens.has(cookieToken(req))) throw new HttpError(401, 'Sign in first.')
      // SameSite=Strict covers CSRF in modern browsers; the JSON content type blocks plain form posts too
      if (['POST', 'PATCH', 'DELETE'].includes(req.method) && !String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'JSON only.')
      const body = ['POST', 'PATCH'].includes(req.method) ? await readJson(req) : {}
      const out = await invoke(req.method, url.pathname, { query: url.searchParams, body, req, res })
      if (!res.headersSent) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(out ?? {}))
      }
    } catch (e) {
      if (res.headersSent) return res.destroy()
      res.writeHead(e.status || 502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: e.message || String(e), ...e.extra }))
    }
  })

  // bring back every account that has a saved session; no password logins at startup
  for (const { id } of db.prepare('select id from accounts where session is not null').all()) connect(id).catch(() => {})

  return { server, sessions }
}
