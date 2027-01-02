# Syncian — by Obsyncian

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/hero-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/hero.png" width="100%" alt="Obsyncian: your vault, the same on every device. A note written on a laptop shows up on a phone.">
</picture>
</p>

**Syncian is a paid, managed sync service for your vault: one always-on encrypted copy that every device syncs against.** You install the plugin, enter a login code and set a passphrase. There is no storage bucket, server or Git repository to set up, and you don't need a Dropbox, S3 or WebDAV account.

The first day is free, no card needed. After that, from $34.90 a year.

<a href="https://community.obsidian.md/plugins/obsyncian"><img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/btn-install.png" height="46" alt="Install in Obsidian"></a> <a href="https://obsyncian.com/pricing"><img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/btn-pricing.png" height="46" alt="Pricing"></a> <a href="https://obsyncian.com"><img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/btn-website.png" height="46" alt="Website"></a>

Works on Windows, macOS, Linux, iOS and Android, in English, Russian, German and French. Mobile syncs while the app is open, because mobile systems don't allow background sync for any plugin.

## Your notes stay yours

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/encryption-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/encryption.png" width="100%" alt="A note is readable on your laptop and phone. Our server only holds a scrambled name and scrambled data.">
</picture>
</p>

Set an encryption passphrase when linking your vault (strongly recommended). File contents **and file names** are then encrypted on your device with AES-256-GCM and a PBKDF2-derived key (600k iterations) before anything is uploaded. Our servers and storage only see ciphertext and random IDs. Without a passphrase, sync works but data is stored unencrypted.

[How encryption works](https://obsyncian.com/encryption) · [Privacy policy](https://obsyncian.com/privacy)

## Two devices never overwrite each other

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/merge-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/merge.png" width="100%" alt="Edits made to different lines on a laptop and a phone are merged into one note. If the same words changed, a conflict copy is saved next to the original.">
</picture>
</p>

Every change is version-checked on the server. Edits that don't overlap are merged into one note. When two devices touch the very same words, you get both versions, one saved next to the original as `Name (conflict 2026-07-04 1130).md`.

## Getting started

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/setup-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/setup.png" width="100%" alt="Three steps: log in with an email code, set a passphrase, create a vault.">
</picture>
</p>

1. Install and enable the plugin, then open **Settings → Syncian**.
2. Log in: type your email, press **Email me a code**, and enter the six digits. (The Telegram tab works too: our bot sends the code.)
3. Set an encryption passphrase (strongly recommended: this is what makes your data unreadable to us).
4. Create a synced vault, or link an existing one from another device. Already syncing somewhere? **Settings → Syncian → Connect another device** there shows a QR code that takes care of steps 2 and 4.

Sync runs automatically on file changes and on an interval. Commands: **Sync now**, **Pause/resume sync**, **Open sync status**.

## Version history and shared vaults

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/history-sharing-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/history-sharing.png" width="100%" alt="A list of earlier versions of a note with Restore buttons, and a shared vault with three people.">
</picture>
</p>

**Version history.** Earlier versions and deleted files are kept for 30 days. Run **Show earlier versions of this file** or **Open deleted files** from the command palette; they are decrypted on your device.

**Sharing** (Standard and Plus). Invite someone by email from your account on obsyncian.com, or from the Telegram bot. They accept, and the vault appears in their plugin as "@you — Vault name". You can revoke access just as easily.

## Publish notes as a website

<p>
<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/publish-phone.png">
  <img src="https://raw.githubusercontent.com/aabulkhairov/obsyncian/main/images/publish.png" width="100%" alt="Notes ticked in Obsidian become a website at obsyncian.com/p/garden.">
</picture>
</p>

Run **Open Publish**, create a site and tick the notes you want on it. They get an address at `obsyncian.com/p/<name>`. Published notes leave end-to-end encryption: a readable copy is stored on our servers so visitors can see it. Everything else stays as it was. On Standard and Plus a site can be private, for readers you approve.

[More about Publish](https://obsyncian.com/publish)

## Plans

| | Lite | Standard | Plus |
|---|---|---|---|
| **Yearly** | **$34.90** | **$48** | **$96** |
| **Monthly** | $3.49 | $5 | $10 |
| **6 months, crypto** | $18.90 | $27 | $54 |
| **Storage** | 1 GB | 5 GB | 20 GB |
| **Vaults** | 1 | 3 | 20 |
| **Largest file** | 25 MB | 100 MB | 250 MB |
| **People you can share a vault with** | – | 5 | 100 |
| **Published sites** | 1 | 3 | 10 |

- **No free plan.** The first day is free on Lite limits and starts when you connect a vault. In Telegram you get 7 days instead for joining our channel. Any charge can be refunded for 14 days.
- **Payment.** By card on obsyncian.com, or in USDT, TON and other coins through Crypto Bot in Telegram. Crypto is a one-off invoice for 6 months or a year, and never renews by itself.

Prices as of December 2026; the current ones are on the [pricing page](https://obsyncian.com/pricing).

**Who it's for:** people who want their vault on a phone and a computer without running anything themselves, at a lower price per GB than the official Sync, or who can't pay for the official Sync with their card.

**Who should pick something else:** if you need version history longer than 30 days, or want first-party support, use the official Obsidian Sync. If you want free and don't mind setup, Syncthing, Remotely Save and Self-hosted LiveSync all work.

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

Questions? Write to us through the [Telegram bot](https://t.me/ObsyncianOfficialBot).

---

Obsidian is a trademark of Dynalist Inc. Obsyncian is an independent project, not affiliated with or endorsed by Obsidian.
