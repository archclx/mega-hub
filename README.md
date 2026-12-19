# mega-hub

Self-hosted web UI for several MEGA accounts side by side. Each account has a label and its own optional proxy (HTTP or SOCKS5) that carries all of that account's traffic: login, API calls, the event channel, uploads and downloads.

## Run

```sh
npm install
npm start              # http://127.0.0.1:8787
```

On first visit you choose the hub password. After that, add accounts from the sidebar with **+**. mega-hub signs in to MEGA (through the account's proxy, if it has one) before it saves anything, and asks for a 2FA code only when MEGA wants one. There's no config file to edit. `.env.example` lists the optional overrides.

Docker: `docker compose up -d --build` (data lives in the `hub-data` volume).

Tests: `npm test`

## Proxies

Use `socks5h://user:pass@host:port` so DNS lookups go through the proxy too. Use `http://user:pass@host:port` for HTTP proxies. Each account in the sidebar shows its route, like `via socks5h · 203.0.113.4`. That's the IP MEGA sees, checked over the same connection path MEGA traffic uses. Right-click an account and choose Check Route to recheck.

megajs's documented `httpAgent`/`httpsAgent` options are ignored on Node 18+ (it calls the built-in `fetch`), so a proxy set that way leaks your real IP. mega-hub passes its own `fetch`, and `test/mega.test.js` checks that login fails against a dead proxy.

## Security

- MEGA passwords and proxy URLs are stored AES-256-GCM encrypted. The key is generated into `data/secret.key`, or comes from `MEGA_HUB_KEY` if you want it kept away from the database. Lose the key and you have to re-add every account.
- The hub password is stored as a scrypt hash. Browser sessions are HttpOnly SameSite=Strict cookies, held in memory.
- The server decrypts files in memory while streaming them, so it sees plaintext.
- By default it binds to loopback only. Whoever opens it first sets the password, so don't expose it before you've done that, and put TLS in front of it.

## Limits

- After a restart, accounts reconnect when you open them. 2FA accounts need a fresh code.
- No pooling and no cross-account moves.
- Delete moves files to the Rubbish Bin. Deleting from inside the bin is permanent.
