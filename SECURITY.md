# Security policy

mega-hub stores MEGA credentials and routes traffic through proxies people rely on for privacy, so security reports get priority.

## Reporting a vulnerability

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue or PR for it.

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a reply within a week.

## What counts

- A MEGA request (login, API, event channel, upload, download) that bypasses the account's proxy
- Decrypted passwords, proxy URLs or sessions reaching the browser, the logs or the database
- Getting past the hub password, or taking over first-run setup on an instance that already has one
- Reading or writing files outside the fixed asset list
- Using `/mcp` without a valid token, or an MCP tool that deletes for good, shares a file or returns credentials
- CSRF or XSS in the hub UI, including through file names or previewed content

## Out of scope

- Running the hub on a public interface without TLS. The README says to put it behind a TLS reverse proxy or VPN.
- Someone with shell access to the host reading `data/secret.key`. Use `MEGA_HUB_KEY` if you need the key kept away from the database.
- Bugs in MEGA itself or in megajs. Report those upstream.

## Supported versions

Only the latest `main` and the newest `ghcr.io/archclx/mega-hub` image get fixes.
