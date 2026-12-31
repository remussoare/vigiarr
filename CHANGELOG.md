# Changelog

All notable changes to Vigiarr will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-31

### Added
- **Vigiarr Vault — Scheduled Encrypted Backups (`/servidor/copias`):** AES-256-GCM encrypted `.vgbk` archives backing up SQLite (hot backup), `/opt/stacks` and Docker volumes to **Local/NAS**, **WebDAV**, or **S3 / Cloudflare R2 / MinIO** (native SigV4) with retention rotation, one-click verification, download, and failure alerts.
- **Installable PWA, Native Web Push, Passkeys, QR Invites & SSO:**
  - Installable PWA (`manifest.webmanifest` + Service Worker) with native RFC 8291 VAPID Web Push notifications (zero external push server required).
  - **WebAuthn / Passkeys** (ES256 / Face ID / Touch ID / hardware keys) for passwordless login.
  - One-use **QR family invitations** with automatic expiry.
  - Optional trusted-proxy SSO header (`VIGIARR_SSO_HEADER`) for Authelia, Authentik or Cloudflare Access.
- **Media & *arr Expansion:**
  - Native **qBittorrent**, **SABnzbd**, and **Prowlarr** integrations (including indexer failure alerts).
  - **Seerr multi-user requests (`X-Api-User`)** with admin approve/decline modal and SQLite-persisted per-user media state (`user_media_state`).
  - Live download progress in MB/speed and ETA across Media queues.
- **Docker & CI/CD 2.0:**
  - **1-Click Stack Templates** with live host port conflict detection and occupying container identification.
  - **CI/CD Rollback & Live Deploy Queue:** async `202` deploys with a live **Running & Queued** panel (step-by-step progress + cancel queued deploys), 1-click commit rollback, healthcheck auto-revert gate, OCI `registry_image` polling, initial `.env` editor when cloning from Git, and automatic manual-deploy status sync.
  - **Offline Volume File Explorer:** browse, edit, upload and download files even on stopped containers via Docker Archive (`tar-mini`), permanent stack+data deletion, complete volume listing with container ownership chips, and technical folder rename.
  - **Live Docker Pull Progress:** real-time downloaded MB, speed and layer extraction progress during image pulls and updates, plus private registry / Forgejo token update detection.
  - **Traefik & Caddy Reverse-Proxy Sync:** auto-detect public HTTPS labels and import them into Uptime monitors in 1 click.
- **Server, Network & Uptime 2.0:**
  - **Direct Host Top Processes:** read live per-process CPU% and RAM% directly from `/host/root/proc/<pid>/stat` without Glances.
  - **Tailscale (Auto-Detected from Docker) & Wake-on-LAN:** automatically reads Tailscale peers directly from a running Tailscale Docker container (zero API key required), paired with Wake-on-LAN devices (UI, automation `wol_wake` action, and Telegram `/red`).
  - **Uptime 2.0:** TCP port checks, HTTP keyword assertions, anti-flapping retries, optional LAN checks, 30d/90d SLA rollups, and automation triggers on outages.
- **Smart Home, Automations & RBAC:**
  - Granular **Family RBAC** permissions (per-module, per-zone, per-camera and Docker control).
  - ONVIF cameras in rules/snapshots, starred clips, live `● REC` badge, multi-module automation buttons, `delay` & `webhook` actions, `rule_runs` history, and AI log diagnostics.
  - Dynamic PVPC/grid electricity buy/sell tariff entities for Energy analytics.

### Changed
- **Server Summary & Containers UX:** moved External Services and a compact Network/Tailscale/WoL card to the top of Server Summary; fixed stack column width and truncation in Containers row view so long stack names never overlap ports.
- **Homelab Mode & Contrast Polish:** improved Home and mobile navigation when Home Assistant is not configured, fixed modal accessibility (`Escape`/`role="dialog"`), mobile `360px` layouts, WebSocket reconnecting indicator, and `nordic`/`soft-ui` theme contrast.
- **Performance:** further Vite lazy route splitting (`index.js` reduced from 587 kB to ~341 kB; `SettingsLayout` reduced from 334 kB to 5.6 kB) and shared `DockerService` with 15 s inspect cache and bounded `dockerLocks`.

### Security
- Removed `?apikey=` query exposure from Radarr/Sonarr posters (proxied safely), hardened Telegram callback role checks and HTML escaping, added IP login rate limiting, `0700` temp backup dirs, `.env` symlink checks, ONVIF POST host verification, stricter `Permissions-Policy`, and updated CSP `img-src` (`'self' data: blob: https:`) so external HTTPS artwork (TMDB, TheTVDB, etc.) loads reliably while keeping `script-src`/`frame-ancestors`/`form-action` strict.

## [0.3.0] - 2026-12-25

### Added
- **Docker CI/CD Deploys (`/docker/despliegues`):** dedicated tab to manage Git webhooks (Forgejo, Gitea, GitHub, GitLab, Bearer CI), Watch/Automatic polling intervals, global deploy history, and one-click "New from Git" project creation.
- **Container Volume Explorer & Enhanced Logs:** browse and edit files inside container mounts; container logs now support timestamps, follow/pause toggle, `.log` download and 100 ms batched streaming.
- **Native ONVIF Cameras & NVR Detections (`/casa/detecciones`):** direct ONVIF camera discovery/probing with `go2rtc` low-latency live streams, fullscreen viewer (native + iOS Safari + CSS fallback), HD/SD stream swap, PTZ controls, dynamic motion-length clip recording (+5 s post-roll, up to 2 min / 45 MB) and configurable retention.
- **Camera Motion Automations (`camera_motion`):** new rule action to arm/disarm ONVIF motion alerts by scope (indoor, outdoor, all, or specific camera) with ready-to-use templates to arm indoor cameras when everyone leaves and disarm on arrival.
- **Direct Linux Host Metrics:** read CPU, RAM, network, temperatures and disks directly from `/proc` and `/sys` without requiring Glances (Glances remains supported as an optional fallback), with live source indicator in Settings → Server.
- **Free Weather (Open-Meteo):** built-in weather provider with city picker in Settings → Connections and hourly + 7-day forecast modal (works with or without Home Assistant).
- **External HTTP/HTTPS & SSL Monitors (`/servidor/monitores`):** monitor external URLs for uptime, latency, 24 h history bars, pre-save URL test (`POST /monitors/test`), TLS certificate expiration alerts, and `0017_uptime_checked_at_idx.sql` index.
- **Interactive Telegram Bot & Daily Summary:** `/menu` inline keyboard to inspect server/Docker/home status and run quick actions directly from Telegram, dual admin/home chat routing, and scheduled daily summary notifications.
- **Global Command Palette (`⌘K` / `Ctrl+K`):** instant keyboard navigation to any section, sub-tab, container or Activity drawer.
- **Unified Smart Home Layout (`CasaLayout`):** consistent tab bar across `/casa/energia`, `luces`, `persianas`, `clima`, `seguridad` and `detecciones`.
- **Per-user Theme in Account (`/cuenta`):** unified account page for all roles, allowing `family` users to choose their own theme and manage active sessions.

### Changed
- **Navigation & Mobile UX:** improved collapsed desktop rail, active state + alert/activity badge on mobile `More` button, auto-hiding mobile bar on scroll, restored mobile filters for cameras and media, and decoupled Home (`/`) so Server/Docker/Media/Weather work even without Home Assistant.
- **Unified Alerts Settings:** merged Alerts & Notifications under `/ajustes/alertas` with URL-synced tabs and removed duplicate settings.
- **Performance:** native Brotli/Gzip HTTP compression in Fastify, Vite `manualChunks` + lazy route splitting (~50% smaller initial JS bundle), aggregated SQLite queries eliminating N+1 bottlenecks, WAL pragmas + performance indexes (`0016_perf_indexes.sql`), adaptive media queue polling, bounded `docker stats` concurrency, and in-flight coalesced ONVIF snapshot caching.

### Security
- Prevented stored secret exfiltration when changing destination host/origin in ntfy, Git Auto-Deploy and ONVIF cameras.
- Hardened container volume file operations with in-container `realpath` symlink-escape checks and excluded `/host/root`.
- Restricted `DELETE /api/media/library/:id` to `admin` users.
- Hardened SSRF protection (IPv6-mapped addresses, DNS lookup validation, manual redirects) across External Monitors, Docker icon downloads and media poster proxy (streaming 5 MB cap).
- Added WebSocket per-user connection limits, topic caps, backpressure checks, webhook rate limiting with uniform `401` responses, stricter CSP headers and `.env` audit logging.

## [0.2.1] - 2026-12-24

### Added
- Initial public preview release with Home Assistant, Docker, Media (Jellyfin/Plex/Radarr/Sonarr/Seerr/Transmission/Cleanuparr), Server/SMART/RAID, Automations with AI assistant, Alerts (ntfy/Telegram) and English/Spanish localization.
