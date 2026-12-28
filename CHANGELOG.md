# Changelog

All notable changes to Vigiarr will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
