import { createApp } from './app.js'
import { deriveKey } from './crypto.js'
import { openDb } from './db.js'

try { process.loadEnvFile() } catch {}

const { ADMIN_PASSWORD, MEGA_HUB_KEY, PORT = '8787', HOST = '127.0.0.1', DB_PATH = 'data/hub.db' } = process.env
if (!ADMIN_PASSWORD || !MEGA_HUB_KEY) {
  console.error('ADMIN_PASSWORD and MEGA_HUB_KEY must be set (see .env.example)')
  process.exit(1)
}

const { server } = createApp({ db: openDb(DB_PATH), key: deriveKey(MEGA_HUB_KEY), adminPassword: ADMIN_PASSWORD })
server.listen(Number(PORT), HOST, () => console.log(`mega-hub on http://${HOST}:${PORT} (user: admin)`))
