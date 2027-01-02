# Contributing to mega-hub

Thanks for taking a look. mega-hub is small on purpose: one Node process, one HTML file, eight runtime dependencies, no build step. Contributions that keep it that way get merged fastest.

## Setup

You need Node.js 22.13 or newer (`node:sqlite` ships unflagged from there).

```sh
git clone https://github.com/archclx/mega-hub.git
cd mega-hub
npm install
npm start      # http://127.0.0.1:8787
npm test       # node:test, no extra runner
```

The first visit asks you to set a hub password. Data goes to `data/` (gitignored). Delete that folder to start over.

You don't need a MEGA account to work on most of the code. `test/app.test.js` builds the whole app around a fake MEGA storage object (`fakeStorage()`), and new server behaviour should be tested the same way.

## Where things live

| Path | What it does |
| --- | --- |
| `src/main.js` | Entry point: reads env, loads or generates the encryption key, starts the server |
| `src/app.js` | HTTP server, routes, hub auth, MEGA session handling |
| `src/mcp.js` | MCP server: the tools agents can call |
| `src/mega.js` | megajs wrapper: proxied `fetch`, login, session resume, error messages |
| `src/crypto.js` | AES-256-GCM for passwords, proxies and sessions at rest |
| `src/db.js` | SQLite schema and migrations |
| `src/avatar.js` | Per-account pixelbot avatars (DiceBear, CC0) |
| `public/index.html` | The entire UI, vanilla JS, no framework |
| `public/assets/` | Vendored tactile engine (sounds, motion) and design tokens |
| `test/` | One test file per module |

## Rules that matter

These protect people's accounts. A PR that breaks one won't be merged, however nice the rest is.

- **Every request to MEGA goes through the account's proxy.** Use `proxyFetch()` from `src/mega.js`. megajs silently ignores its documented `httpAgent` options on Node 18+, so a proxy set any other way leaks the real IP. `test/mega.test.js` checks this; keep it passing and extend it if you add a new network path.
- **Secrets stay encrypted and server-side.** MEGA passwords, proxy URLs (they often carry credentials) and sessions are encrypted with `encrypt()` before they touch the database. The UI only ever sees a proxy's scheme and host. Never log or return a decrypted value.
- **No path from a URL reaches the filesystem.** Static files are served from the fixed `ASSETS` map in `src/app.js`. To add a public file, add one entry there and a test.
- **No third-party requests from the UI.** No CDNs, web fonts or analytics. The hub often runs behind a proxy for privacy reasons.
- **Agents can't do anything irreversible.** No MCP tool deletes for good, makes a file public or returns credentials. File names and contents can carry instructions aimed at the agent, so assume it can be tricked.
- **Don't trigger extra MEGA logins.** MEGA flags accounts that log in repeatedly. Resume saved sessions; only fall back to a password login when the session is actually dead.

## Making a change

1. Open an issue first for anything bigger than a bug fix, so we can agree on the shape before you write it.
2. Branch from `main`, keep each commit to one logical change, and write the message in the imperative: `Add folder upload`, not `Added folder upload`.
3. Add or update a test for any new branch of logic. `npm test` must pass on Node 22 and 24 (CI checks both).
4. For UI changes, check light mode, dark mode and a narrow window, and include a before/after screenshot in the PR.
5. Open the PR and fill in the template: what changed, why, how to test it.

## Dependencies

Adding a runtime dependency needs a good reason in the PR. If the standard library or a few lines of code can do it, prefer that.

## Reporting security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
