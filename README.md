# mega-hub

Self-hosted web UI for several MEGA accounts side by side. Each account has a label and its own optional proxy (HTTP or SOCKS5) that carries all of that account's traffic: login, API calls, the event channel, uploads and downloads.

## Run

```sh
cp .env.example .env   # set ADMIN_PASSWORD, and MEGA_HUB_KEY=$(openssl rand -hex 32)
npm install
npm start              # http://127.0.0.1:8787, user "admin"
```

Docker: `docker compose up -d --build` (the data lives in `./data`).

Tests: `npm test`

## Proxies

Use `socks5h://user:pass@host:port` so DNS lookups go through the proxy too. Use `http://user:pass@host:port` for HTTP proxies. After adding an account, hit **Check egress IP** to confirm the IP MEGA will see.

megajs's documented `httpAgent`/`httpsAgent` options are ignored on Node 18+ (it calls the built-in `fetch`), so a proxy set that way leaks your real IP. mega-hub passes its own `fetch`, and `test/mega.test.js` checks that login fails against a dead proxy.

## Security

- MEGA passwords and proxy URLs are stored AES-256-GCM encrypted with `MEGA_HUB_KEY`. Lose the key and you have to re-add every account.
- The server decrypts files in memory while streaming them, so it sees plaintext.
- By default it binds to loopback only, behind HTTP Basic auth. Put TLS in front of it before exposing it anywhere.

## Limits

- Sessions are in memory. After a restart, every account has to be connected again, and 2FA accounts need a fresh code.
- No pooling and no cross-account moves.
- Delete moves files to the Rubbish Bin. Deleting from inside the bin is permanent.
