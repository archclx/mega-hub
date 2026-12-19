import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createApp } from './app.js'
import { deriveKey } from './crypto.js'
import { openDb } from './db.js'

try { process.loadEnvFile() } catch {}

const { PORT = '8787', HOST = '127.0.0.1', DB_PATH = 'data/hub.db' } = process.env

// MEGA_HUB_KEY lets you keep the key away from the database; otherwise one is generated next to it
let secret = process.env.MEGA_HUB_KEY
if (!secret) {
  const keyFile = join(dirname(DB_PATH), 'secret.key')
  mkdirSync(dirname(keyFile), { recursive: true })
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  secret = readFileSync(keyFile, 'utf8').trim()
}

const { server } = createApp({ db: openDb(DB_PATH), key: deriveKey(secret) })
server.listen(Number(PORT), HOST, () => console.log(`mega-hub on http://${HOST}:${PORT}`))
