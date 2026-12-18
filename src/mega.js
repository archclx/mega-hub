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
  mtime: f.timestamp || 0
})
