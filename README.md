<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.png">
    <img alt="mega-hub: every MEGA account in one tab, each through its own proxy" src="docs/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/archclx/mega-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/archclx/mega-hub/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-0a0a0a"></a>
  <a href="https://github.com/archclx/mega-hub/pkgs/container/mega-hub"><img alt="Docker image on GHCR" src="https://img.shields.io/badge/ghcr.io-archclx%2Fmega--hub-0a0a0a?logo=docker&logoColor=white"></a>
</p>

Self-hosted web UI for several MEGA accounts side by side. Each account gets a label and its own optional proxy (HTTP or SOCKS5) that carries all of that account's traffic: login, API calls, the event channel, uploads and downloads.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/all-accounts-dark.png">
  <img alt="The All accounts view: three accounts with their proxies, exit IPs and storage, and one merged file list" src="docs/screenshots/all-accounts.png">
</picture>

## What it does

- **One list for every account.** The All accounts view merges each drive's files and shows free space per account. Pick an account to browse just that drive.
- **A proxy per account.** `socks5h`, `socks5`, `socks4` or `http(s)`. Each account shows the exit IP MEGA actually sees, checked over the same connection path.
- **The file work you'd expect.** Upload by drag and drop, download, preview images, video, audio, PDFs and text in place, create folders, rename, move, share and unshare links, and restore or delete for good from the Rubbish Bin.
- **Keyboard first.** Arrow keys, Enter to open, Backspace to go up, F2 to rename, Delete to bin, the context-menu key for actions.
- **No repeat logins.** MEGA flags accounts that sign in over and over, so sessions are saved encrypted and resumed after restarts. 2FA codes are asked for only when MEGA wants one.
- **Open to AI agents.** A built-in [MCP](#ai-agents-mcp) server lets Claude and other agents search, read and organise every drive.
- **Nothing to configure.** Set the hub password on first visit and add accounts from the sidebar.

<p align="center"><img alt="Opening an account, a folder and a photo preview, then switching accounts" src="docs/demo.gif" width="100%"></p>

## Quick start

### Docker

```sh
docker run -d --name mega-hub --init \
  -p 127.0.0.1:8787:8787 \
  -v mega-hub-data:/data \
  ghcr.io/archclx/mega-hub:latest
```

Open http://127.0.0.1:8787 and choose the hub password. Images are built for `linux/amd64` and `linux/arm64`.

To build from source instead: `docker compose up -d --build` (data lives in the `hub-data` volume).

### Node.js

Needs Node.js 22.13 or newer.

```sh
git clone https://github.com/archclx/mega-hub.git
cd mega-hub
npm install
npm start              # http://127.0.0.1:8787
```

On first visit you choose the hub password. After that, add accounts from the sidebar with **+**. mega-hub signs in to MEGA (through the account's proxy, if it has one) before it saves anything, so a typo never lands in the list.

## Configuration

Everything is optional. Set these in the environment or a `.env` file (see `.env.example`).

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | Port to listen on |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Interface to bind. Keep loopback unless a TLS proxy or VPN is in front |
| `DB_PATH` | `data/hub.db` (`/data/hub.db` in Docker) | SQLite database location |
| `MEGA_HUB_KEY` | generated into `secret.key` next to the database | Encryption key, if you'd rather keep it away from the database |

## Proxies

Use `socks5h://user:pass@host:port` so DNS lookups go through the proxy too. Use `http://user:pass@host:port` for HTTP proxies. Each account in the sidebar shows its route, like `via socks5h · 203.0.113.4`. That's the IP MEGA sees, checked over the same connection path MEGA traffic uses. Right-click an account and choose Check route to recheck.

megajs's documented `httpAgent`/`httpsAgent` options are ignored on Node 18+ (it calls the built-in `fetch`), so a proxy set that way leaks your real IP. mega-hub passes its own `fetch`, and `test/mega.test.js` checks that login fails against a dead proxy.

## AI agents (MCP)

mega-hub is also an MCP server. Open the gear menu, choose **Connect an AI agent** and create a token. The dialog gives you a ready-made command for Claude Code:

```sh
claude mcp add --transport http mega-hub http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer mhub_..."
```

Any other client that speaks Streamable HTTP and can send a header works too. An agent gets these tools, for every connected account:

| Tool | What it does |
| --- | --- |
| `list_accounts` | Accounts with used and total space |
| `list_folder`, `search_files` | Browse one drive, or find by name across all of them |
| `read_text_file` | Read a text file in chunks |
| `write_text_file` | Save a new text file, never over an existing one |
| `create_folder`, `rename`, `move` | Organise |
| `move_to_bin` | Move to the Rubbish Bin |

There is no tool for deleting permanently, creating share links or managing accounts. Agents never see MEGA passwords, emails or proxies. What an agent reads goes to whichever AI provider it uses, over its own connection and not the account's proxy.

## Security

- MEGA passwords, proxy URLs and saved sessions are stored AES-256-GCM encrypted. The key is generated into `data/secret.key`, or comes from `MEGA_HUB_KEY`. Lose the key and you have to re-add every account.
- The hub password is stored as a scrypt hash. Browser sessions are HttpOnly SameSite=Strict cookies, held in memory, so a restart signs you out.
- The server decrypts files in memory while streaming them, so it sees plaintext.
- `/mcp` is off until you create a token. Only the token's SHA-256 hash is stored, it opens nothing but `/mcp`, and replacing or removing it in the hub takes effect at once.
- It binds to loopback by default. Whoever opens it first sets the password, so don't expose it before you've done that, and put TLS in front of it.
- `robots.txt` and a `noindex` tag keep the login page out of search engines.

Found a hole? See [SECURITY.md](SECURITY.md).

## More screenshots

<table>
  <tr>
    <td width="33%"><a href="docs/screenshots/account.png"><img alt="A single account's Photos folder with thumbnails" src="docs/screenshots/account.png"></a></td>
    <td width="33%"><a href="docs/screenshots/preview.png"><img alt="Previewing a photo in place" src="docs/screenshots/preview.png"></a></td>
    <td width="33%"><a href="docs/screenshots/add-account.png"><img alt="Adding a MEGA account with a colour, label and proxy" src="docs/screenshots/add-account.png"></a></td>
  </tr>
  <tr>
    <td align="center">One account, with thumbnails</td>
    <td align="center">In-place preview</td>
    <td align="center">Adding an account</td>
  </tr>
</table>

Screenshots use demo data: fake accounts, generated images and RFC 5737 documentation IPs.

## Limits

- After a restart, accounts with a saved session reconnect on their own. Accounts with 2FA and no saved session need a fresh code.
- No pooling and no cross-account moves.
- Delete moves files to the Rubbish Bin. Deleting from inside the bin is permanent.
- After a session resume, folders other people share *to* an account won't decrypt. The account's own drive is fine.

## Development

```sh
npm test
```

No build step: `public/index.html` is the whole UI and `src/` is the server. [CONTRIBUTING.md](CONTRIBUTING.md) covers the layout and the rules that keep accounts safe.

## Credits

[megajs](https://github.com/qgustavor/mega) does the MEGA protocol work. Account avatars are DiceBear's [Pixelbot](https://www.dicebear.com) style (CC0).

mega-hub is an independent project. It is not affiliated with or endorsed by Mega Limited. MEGA and the MEGA logo are trademarks of Mega Limited.

## License

[MIT](LICENSE)
