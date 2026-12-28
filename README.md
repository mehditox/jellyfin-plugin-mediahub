# Media Hub — Jellyfin Plugin

All-in-one, self-contained Jellyfin plugin for **Jellyfin Web**, **Jellyfin mobile apps (Android/iOS)**, **mobile browsers**, and **Jellyfin Media Player (Chromium 87 / QtWebEngine)** that adds a slide-over media management drawer directly inside Jellyfin — with **zero CORS issues** and **no exposed backend ports**.

## Features

- **Discover & Request** — Browse Seerr / Jellyseerr / Overseerr trending, search movies & TV shows, 1-click movie requests, per-season TV picker, and Radarr/Sonarr Force Search.
- **Downloads & Requests** — Live qBittorrent queue with progress bars, speed, ETA, seeds, and `Top` / `Pause` / `Resume` / `Pause All` / `Resume All` controls (supports both qBittorrent v4 and v5 APIs), plus recent Seerr requests.
- **Drive & Storage** — Automatic local Jellyfin server disk usage (`DriveInfo`) plus an optional external storage / rclone JSON health endpoint.
- **Server-Side Secrets** — API keys and qBittorrent credentials stay inside Jellyfin's plugin configuration and are never sent to browsers.
- **Graceful Modularity** — Leave any service URL blank in settings to disable that integration cleanly.
- **Mobile & Non-Admin Access** — Works on Jellyfin Android/iOS apps and mobile browsers. Unchecking **Restrict Media Hub UI to Administrators** lets non-admin users browse and submit requests in **Discover & Request**, while **Downloads**, **Force Search**, and **Storage** remain strictly Admin-only.
- **Zero-Dependency UI Injection** — Automatically uses a 3-tier injection chain:
  1. **JavaScript Injector** plugin (if installed)
  2. **File Transformation** plugin (in-memory `index.html` patch, if installed)
  3. **Direct `index.html` fallback** (if the Jellyfin web root is writable; can be toggled in settings)

## Compatibility

One repository URL supports all active Jellyfin versions automatically:

| Jellyfin Server | .NET Target | `targetAbi` |
|---|---|---|
| **10.10.x** | `net8.0` | `10.10.0.0` |
| **10.11.x** | `net9.0` | `10.11.0.0` |
| **12.4.x+** | `net10.0` | `12.4.0.0` |

## Installation (Plugin Repository)

1. In Jellyfin, open **Dashboard → Plugins → Repositories** and click **`+`**.
2. Set:
   - **Repository Name:** `Media Hub`
   - **Repository URL:**
     ```text
     https://raw.githubusercontent.com/mehditox/jellyfin-plugin-mediahub/main/manifest.json
     ```
3. Go to **Catalog → General → Media Hub → Install** (Jellyfin automatically selects the build matching your server version).
4. **Restart Jellyfin**.

## Configuration

1. Open **Dashboard → Plugins → Media Hub**.
2. Fill in the URLs and API keys for whichever services you run (**Seerr/Jellyseerr/Overseerr**, **qBittorrent**, **Radarr**, **Sonarr**, and/or an optional **Storage Status JSON URL**).
3. Click **Save**, then click **Test Connections** to verify connectivity.
4. Refresh Jellyfin Web or reopen Jellyfin Media Player — click **`+ Request`** in the top bar (or press `Ctrl+Shift+R`).

> **Note for read-only Docker containers:** If your Jellyfin container mounts `/jellyfin/jellyfin-web` read-only, install either the **JavaScript Injector** or **File Transformation** plugin — Media Hub detects and registers with either automatically on startup.

## Endpoints

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `GET` | `/MediaHub/client.js` | Anonymous | Embedded Chromium 87-safe client UI script |
| `GET` | `/MediaHub/ui-config` | Authenticated | Safe boolean feature flags (including `isAdmin`, no secrets) |
| `GET` | `/MediaHub/overview` | Admin | qBittorrent queue, enriched Seerr requests, storage JSON, disk info |
| `GET` | `/MediaHub/trending` | Admin (or Auth*) | Seerr trending discover |
| `GET` | `/MediaHub/search?q=...` | Admin (or Auth*) | Seerr search |
| `GET` | `/MediaHub/tv/{tmdbId}` | Admin (or Auth*) | Seerr TV seasons metadata |
| `POST` | `/MediaHub/request` | Admin (or Auth*) | Create Seerr movie/TV request |
| `POST` | `/MediaHub/force-search` | Admin | Trigger Radarr `MoviesSearch` or Sonarr `SeriesSearch` |
| `POST` | `/MediaHub/qbt/action` | Admin | qBittorrent `stop`, `start`, `topPrio`, or `reannounce` |
| `POST` | `/MediaHub/test` | Admin | Test configured upstream connections |

> \* Available to any authenticated Jellyfin user when **Restrict Media Hub UI to Administrators** is unchecked.

## Building from Source

Requires the .NET 10 SDK (builds all three targets):

```bash
# Jellyfin 10.10 (net8.0)
dotnet publish -c Release -p:JellyfinTarget=10.10 -o ./out/10.10

# Jellyfin 10.11 (net9.0)
dotnet publish -c Release -p:JellyfinTarget=10.11 -o ./out/10.11

# Jellyfin 12.4 (net10.0)
dotnet publish -c Release -p:JellyfinTarget=12.4 -o ./out/12.4
```

## License

[MIT](LICENSE)
