# Syncian — by Obsyncian

![Obsyncian — end-to-end encrypted sync and backup for your Obsidian vault](images/banner.svg)

**Syncian is a paid, managed sync service for your vault: one always-on encrypted copy that every device syncs against.** You install the plugin, enter a login code and set a passphrase. There is no storage bucket, server or Git repository to set up, and you don't need a Dropbox, S3 or WebDAV account.

**Pay by card, or in crypto (USDT, TON and other coins) for 6 months or a year.** Single files can be up to 25 MB on Lite, 100 MB on Standard and 250 MB on Plus.

| | |
|---|---|
| **What it is** | Hosted sync and backup, run by Obsyncian. Storage is included. |
| **Price** | Lite $34.90 a year ($3.49 monthly) · Standard $48 a year ($5 monthly) · Plus $96 a year ($10 monthly) |
| **Free plan** | None. The first day is free on Lite limits, no card needed, and starts when you connect a vault. In Telegram you get 7 days instead for joining our channel. 14-day refund on any charge. |
| **Lite** | 1 GB, 1 vault, files up to 25 MB |
| **Standard** | 5 GB, 3 vaults, files up to 100 MB, share a vault with 5 people |
| **Plus** | 20 GB, 20 vaults, files up to 250 MB, share a vault with 100 people |
| **Encryption** | AES-256-GCM on your device, contents and file names, once you set a passphrase |
| **Platforms** | Windows, macOS, Linux, iOS, Android. Mobile syncs while the app is open. |
| **Languages** | English, Russian, German and French, following Obsidian's own language setting |
| **Payment** | Card on obsyncian.com, or USDT, TON and other coins through Crypto Bot in Telegram. Crypto is a one-off invoice for 6 months ($18.90, $27 or $54) or a year, and never renews by itself. |
| **Version history** | Earlier versions and deleted files for 30 days, restored from inside Obsidian and decrypted on your device. |

Prices as of December 2026; the current ones are on the [pricing page](https://obsyncian.com/pricing).

**Who it's for:** people who want their vault on a phone and a computer without running anything themselves, at a lower price per GB than the official Sync, or who can't pay for the official Sync with their card.

**Who should pick something else:** if you need version history longer than 30 days, or want first-party support, use the official Obsidian Sync. If you want free and don't mind setup, Syncthing, Remotely Save and Self-hosted LiveSync all work.

**[Website](https://obsyncian.com)** · **[Telegram bot](https://t.me/ObsyncianOfficialBot)** · **[Pricing](https://obsyncian.com/pricing)** · **[How encryption works](https://obsyncian.com/encryption)** · **[Privacy policy](https://obsyncian.com/privacy)**

---

## Why Obsyncian

🔐 **We can't read your notes.** Set an encryption passphrase when linking your vault (strongly recommended) and file contents **and file names** are encrypted on your device — AES-256-GCM with a PBKDF2-derived key (600k iterations) — before anything is uploaded. Our servers and storage only ever see ciphertext and random IDs. Without a passphrase, sync works but data is stored unencrypted.

🛟 **Your notes can't be silently lost.** Every change is version-checked on the server, so two devices can never overwrite each other. If you edit the same note in two places, edits that don't overlap are merged into one note; when they touch the very same words you get *both* versions — one saved next to the original as `Name (conflict 2026-07-04 1130).md`. Deletes are tombstones rather than instant erasure, and replaced file versions are kept on the server for 30 days: **Show earlier versions of this file** and **Open deleted files** in the command palette bring them back.

⚡️ **Zero setup.** Install → get a login code by email → set a passphrase → done. No VPS, no SSH keys, no CouchDB, no cloud-storage accounts to wire up.

📱 **Desktop and mobile.** Windows, macOS, Linux, iOS, Android. Syncs while the app is open (mobile operating systems don't allow background sync for any plugin).

👥 **Share a vault** (paid plans): invite someone by email from your account on obsyncian.com, or from the Telegram bot — they accept and the vault appears in their plugin as "@you — Vault name". Revoke access just as easily.

💳 **Payment that works where you live.** Pay by card on obsyncian.com, monthly or yearly, or in USDT and other cryptocurrencies through Telegram's Crypto Bot, for 6 months or a year.

## Getting started

1. Install and enable the plugin, then open **Settings → Syncian**.
2. Log in: type your email, press **Email me a code**, and enter the six digits. (The Telegram tab works too: our bot sends the code.)
3. Set an encryption passphrase (strongly recommended — this is what makes your data unreadable to us).
4. Create a synced vault, or link an existing one from another device. Already syncing somewhere? **Settings → Syncian → Connect another device** there shows a QR code that takes care of steps 2 and 4.

Sync runs automatically on file changes and on an interval. Commands: **Sync now**, **Pause/resume sync**, **Open sync status**.

## FAQ

**What happens if I forget my passphrase?**
Your synced data becomes unrecoverable — that's the flip side of real end-to-end encryption. Your local files are untouched; reset and re-sync with a new passphrase.

**What about conflicts?**
Nothing is lost. By default, edits to different parts of a note are merged automatically; when two devices change the same words, the losing version is written next to the file as a conflict copy. Canvases are merged card by card. Prefer a copy every time? Set **Conflict resolution** to **Create conflict file** in the plugin settings.

**How is it cheaper than alternatives?**
Architecture: encrypted file bytes travel directly between your device and object storage via short-lived signed URLs — they never pass through our servers. That's radically cheaper to run, and the price reflects it.

## Disclosures (per Obsidian developer policies)

- **Account required** for the plugin to function.
- **Payment required.** There is no free plan. Syncing needs a paid plan (Lite, Standard or Plus) or the one-time free trial. Plans are bought outside the plugin, by card on obsyncian.com or in crypto through our [Telegram bot](https://t.me/ObsyncianOfficialBot). When you exceed quota, sync stops accepting new data; existing data stays downloadable.
- **Network use.** The plugin talks to the Obsyncian API (`obsyncian.com` by default) for authentication and sync metadata, and transfers encrypted file data directly to Cloudflare R2 object storage via short-lived signed URLs. No other remote services are used.
- **Server code.** This plugin is open source (MIT) — including all encryption code, which is auditable here. The server implementation is currently closed-source.
- **Telemetry.** The plugin sends no telemetry. Server-side we keep operational records (account identity, request metadata, storage usage) as described in the [privacy policy](https://obsyncian.com/privacy).
- **Lost passphrases make synced data unrecoverable** — see FAQ above.

## Self-hosting

The plugin lets you point **Server URL** at any compatible API instance. The server implementation is not published yet; a self-hosting guide is planned.

---

Obsidian is a trademark of Dynalist Inc. Obsyncian is an independent project, not affiliated with or endorsed by Obsidian.
