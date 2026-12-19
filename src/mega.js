import nodeFetch from 'node-fetch'
import { Storage } from 'megajs'
import { ProxyAgent } from 'proxy-agent'

// megajs >=1.3 uses globalThis.fetch (undici), which ignores its documented httpAgent/httpsAgent
// options, so a proxy set that way silently leaks the real IP. node-fetch honours `agent`.
// Accepts http://, https://, socks5://, socks5h:// (socks5h resolves DNS through the proxy).
export function proxyFetch (proxy) {
  if (!proxy) return undefined
  const agent = new ProxyAgent({ getProxyForUrl: () => proxy })
  return (url, opts = {}) => nodeFetch(url, { ...opts, agent })
}

export async function login ({ email, password, proxy, code }) {
  const storage = new Storage({ email, password, secondFactorCode: code || undefined, fetch: proxyFetch(proxy) })
  await storage.ready
  return storage
}

export async function egressIp (proxy) {
  const r = await (proxyFetch(proxy) || fetch)('https://api.ipify.org', { signal: AbortSignal.timeout(15000) })
  return (await r.text()).trim()
}

export const toItem = f => ({
  id: f.nodeId,
  name: f.name,
  dir: !!f.directory,
  size: f.size || 0,
  mtime: f.timestamp || 0,
  shared: !!f.shareURL
})

// megajs error strings -> something a person can act on
export function friendlyError (e, viaProxy) {
  const m = String(e?.message || e)
  if (m.includes('EMFAREQUIRED')) return { status: 422, error: 'This account has two-factor authentication. Enter the 6-digit code.', needs2fa: true }
  if (m.includes('ENOENT (-9)')) return { status: 422, error: 'MEGA didn’t accept that email and password.' }
  if (/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|Socks|proxy|socket/i.test(m)) return { status: 502, error: `Couldn’t reach MEGA${viaProxy ? ' through the proxy' : ''}: ${m}` }
  return { status: 502, error: m }
}
