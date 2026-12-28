# Media Hub — Jellyfin Plugin

[![Latest Release](https://img.shields.io/github/v/release/mehditox/jellyfin-plugin-mediahub?style=flat-square&color=00a4dc)](https://github.com/mehditox/jellyfin-plugin-mediahub/releases)
[![Jellyfin Compatibility](https://img.shields.io/badge/Jellyfin-10.10%20%7C%2010.11%20%7C%2012.4+-aa5cc3?style=flat-square)](https://github.com/mehditox/jellyfin-plugin-mediahub/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

**Stop switching tabs between Jellyfin, Jellyseerr/Overseerr, qBittorrent/SABnzbd/Transmission, Radarr, and Sonarr.**

Media Hub is an all-in-one, self-contained Jellyfin plugin that adds a native dark-glass media management drawer and inline search requests directly inside **Jellyfin Web**, **Jellyfin Media Player (Desktop)**, and **Jellyfin Mobile (Android & iOS apps + mobile browsers)** — with **zero CORS issues** and **no exposed backend ports**.

---

## Quick Install (30 Seconds)

1. Open **Jellyfin Dashboard → Plugins → Repositories** and click **`+`**.
2. Paste this Repository URL:
   ```text
   https://raw.githubusercontent.com/mehditox/jellyfin-plugin-mediahub/main/manifest.json
   ```
3. Go to **Catalog → General → Media Hub → Install** (Jellyfin automatically selects the build for `10.10.x`, `10.11.x`, or `12.4.x+`).
4. **Restart Jellyfin**, open **Dashboard → Plugins → Media Hub**, enter the URLs/API keys for the services you use, click **Save**, and click **Test Connections**.

---

## Features

- **Discover & Request** — Browse Seerr / Jellyseerr / Overseerr trending, search movies & TV shows, 1-click movie requests, per-season TV picker, and Radarr/Sonarr **Force Search**.
- **Inline Jellyfin Search Integration** — Searching inside Jellyfin's normal search page automatically shows a **"Not in Library? Request from Seerr"** strip with 1-click Request / Select Seasons buttons.
- **Unified Download Queue** — Live progress, speed, ETA, and `Pause` / `Resume` / `Pause All` / `Resume All` controls across **qBittorrent** (v4 & v5), **SABnzbd** (Usenet), and **Transmission** — all in one unified queue.
- **Drive & Storage Health** — Automatic local server disk usage (`DriveInfo`) plus an optional external storage / rclone JSON health endpoint.
- **Mobile & Phone Ready** — Full-screen responsive drawer with safe-area notch padding, compact mobile `+` launcher, floating fallback button, `44px` touch targets, and optional non-admin **Discover & Request** access for family/friends on phones.
- **Zero-Dependency UI Injection** — 3-tier automatic injection chain:
  1. **JavaScript Injector** plugin (if installed)
  2. **File Transformation** plugin (in-memory `index.html` patch, if installed)
  3. **Direct `index.html` fallback** (when web root is writable; toggleable in settings)
- **Server-Side Secrets & Modularity** — All API keys and passwords stay inside Jellyfin's server config (`Jellyfin.Plugin.MediaHub.xml`). Leave any service blank to disable it cleanly.

---

## Compatibility

One `manifest.json` URL automatically serves the matching build for every active Jellyfin release:

| Jellyfin Server | .NET Target | `targetAbi` |
|---|---|---|
| **10.10.x** | `net8.0` | `10.10.0.0` |
| **10.11.x** | `net9.0` | `10.11.0.0` |
| **12.4.x+** | `net10.0` | `12.4.0.0` |

> **Read-only Docker containers:** If your container mounts `/jellyfin/jellyfin-web` read-only, install either **JavaScript Injector** or **File Transformation** — Media Hub detects and registers with either automatically on startup.

---

## Endpoints

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `GET` | `/MediaHub/client.js` | Anonymous | Embedded Chromium 83+/mobile-safe client UI script |
| `GET` | `/MediaHub/ui-config` | Authenticated | Safe boolean flags (`enabled`, `adminOnly`, `inlineSearch`, `isAdmin`, configured services) |
| `GET` | `/MediaHub/overview` | Admin | Unified download queue (qBT/SAB/Transmission), Seerr requests, storage JSON, disk info |
| `GET` | `/MediaHub/trending` | Authenticated* | Seerr trending discover |
| `GET` | `/MediaHub/search?q=...` | Authenticated* | Seerr search |
| `GET` | `/MediaHub/tv/{tmdbId}` | Authenticated* | Seerr TV seasons metadata |
| `POST` | `/MediaHub/request` | Authenticated* | Create Seerr movie/TV request |
| `POST` | `/MediaHub/force-search` | Admin | Trigger Radarr `MoviesSearch` or Sonarr `SeriesSearch` |
| `POST` | `/MediaHub/download/action` | Admin | `stop`/`start`/`topPrio`/`reannounce` across qBittorrent, SABnzbd, Transmission (`qbt/action` alias supported) |
| `POST` | `/MediaHub/test` | Admin | Test all configured upstream connections |

*\*Requires Administrator when **Restrict Media Hub UI to Administrators** is enabled (default).*

---

## Building from Source

Requires the .NET 10 SDK (builds all three targets):

```bash
dotnet publish -c Release -p:JellyfinTarget=10.10 -o ./out/10.10
dotnet publish -c Release -p:JellyfinTarget=10.11 -o ./out/10.11
dotnet publish -c Release -p:JellyfinTarget=12.4  -o ./out/12.4
```

## Companion App

Looking for a standalone desktop & Android app outside Jellyfin? Check out **[JellyControl](https://github.com/mehditox/jellycontrol)**.

## License

[MIT](LICENSE)
