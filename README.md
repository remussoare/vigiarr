<p align="center">
  <img src="apps/web/public/vigiarr.png" alt="Vigiarr" width="80" />
</p>

<h1 align="center">Vigiarr</h1>

<p align="center">
  <strong>One self-hosted dashboard for your smart home, media stack, Docker server, cameras and automations.</strong><br/>
  Fast on desktop. Native-feeling on mobile. Single Docker container with SQLite.
</p>

**English** · [Español](README.es.md)

<p align="center">
  <img src="https://img.shields.io/badge/version-0.4.0-0ea5e9?style=flat-square" alt="Version 0.4.0" />
  <img src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker amd64 & arm64" />
  <img src="https://img.shields.io/badge/license-AGPL--3.0-10b981?style=flat-square" alt="License AGPL-3.0" />
  <img src="https://img.shields.io/badge/languages-EN%20%7C%20ES-6366f1?style=flat-square" alt="English and Spanish" />
</p>

![Vigiarr Demo](docs/demo.gif)

---

## Quick Start (1 minute)

No `.env` file or manual folders required. Save this as `docker-compose.yml`:

```yaml
services:
  vigiarr:
    image: ghcr.io/remussoare/vigiarr:latest
    container_name: vigiarr
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      TZ: Europe/Madrid
    volumes:
      - vigiarr-data:/data
      - /opt/stacks:/opt/stacks                  # Compose projects (auto-created)
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc/mdstat:/host/proc/mdstat:ro
      - /sys:/host/sys:ro
      - /:/host/root:ro,rslave                   # Direct host metrics (no Glances needed)

volumes:
  vigiarr-data:
```

Start it:

```bash
docker compose up -d
```

Then open **`http://YOUR-SERVER-IP:8080`** from your local network, create your admin account (2FA included), and connect only the services you use in **Settings → Connections** (everything is optional — Home Assistant is not required).

> [!NOTE]
> Need bundled `ntfy` or reverse proxy / Cloudflare Tunnel setup? See the full [docker-compose.yml](docker-compose.yml) and the guides below.

---

## Why Vigiarr exists

Running a home server and a smart home usually means juggling half a dozen heavy or mobile-unfriendly apps. **Vigiarr** brings **Home, Media, Docker & CI/CD, ONVIF Cameras, Server Health, Uptime and Automations** into one fast, modular container that feels great on both desktop and phone.

| Module | What you can do | Integrates with |
|---|---|---|
| **Home & Cameras** | Rooms, lights, blinds, climate, solar/battery/grid energy flow with dynamic tariffs, **native ONVIF cameras** (`go2rtc` low-latency live stream, fullscreen, PTZ, starred clips, dynamic motion clips) & **free weather** | Home Assistant, ONVIF (`go2rtc`), Open-Meteo |
| **Media** | Recently added, discovery, multi-user 1-tap requests & approvals, trailers, live download queue (MB/speed/ETA) & release calendar | Jellyfin, Plex, Seerr, Radarr, Sonarr, Prowlarr, Transmission, qBittorrent, SABnzbd, Cleanuparr |
| **Docker & CI/CD** | Containers (live MB pull progress, logs + `.log` download, terminal, online/offline volume editor, port-conflict detection, 1-click templates & rollback), Compose projects & **Git/Webhook/OCI auto-deploys with live queue** | Docker Engine, Git, Forgejo, GitHub, GitLab, Traefik / Caddy |
| **Server, Vault & Network** | Direct Linux host CPU/RAM/GPU/processes/network, disks, RAID, SMART tests, **Uptime 2.0 (HTTP/TCP/SSL/SLA)**, **Vigiarr Vault encrypted backups**, **Tailscale (auto Docker)** & **Wake-on-LAN** | Direct Linux host (`/proc`, `/sys`), Tailscale (Docker), Local/NAS, WebDAV, S3/R2/MinIO, Glances (optional), `smartmontools` |
| **Automations & Bot** | Visual + YAML rules (with AI assistant & log diagnostics), unified alerts, **PWA native Web Push**, **interactive Telegram `/menu` bot** & daily summaries | Telegram, Web Push (VAPID), ntfy, Ollama, OpenAI, Claude, Gemini, OpenRouter |

<details>
<summary><strong>✨ Full feature highlights (click to expand)</strong></summary>

- **Docker & CI/CD without gaps:** 1-click stack templates, live port-conflict owner detection, online & offline volume file explorer/editor, live pull MB/speed/extraction progress, 1-click rollback with healthcheck gate, live deploy queue panel, and Traefik/Caddy proxy import.
- **Vigiarr Vault Backups:** scheduled AES-256-GCM encrypted `.vgbk` backups of SQLite, `/opt/stacks` and Docker volumes to Local/NAS, WebDAV, or S3/R2/MinIO with verification and rotation.
- **Fast cameras & NVR:** native ONVIF discovery, instant `go2rtc` live video with audio, fullscreen mode, HD/SD switch, PTZ, dynamic motion-length clips (+5 s post-roll), starred clips and indoor arm/disarm automations.
- **Installable PWA & Mobile-first UX:** installable app with native VAPID Web Push, Passkeys (WebAuthn), QR family invites, granular Family RBAC, global `⌘K` / `Ctrl+K` Command Palette, 7 themes and English / Spanish UI.
- **Security first:** Admin (mandatory 2FA/TOTP, LAN-restricted initial setup), optional trusted-proxy SSO (`VIGIARR_SSO_HEADER`), encrypted secrets, SSRF/CSRF/CSP hardening and audit logs.

</details>

---

## Screenshots

| | |
|---|---|
| ![Home](docs/screenshots/home.jpg) | ![Media](docs/screenshots/media.jpg) |
| **Home Dashboard** | **Media Library, Discovery & Downloads** |
| ![Docker](docs/screenshots/docker.jpg) | ![Energy](docs/screenshots/energy.jpg) |
| **Docker Containers & Stacks** | **Energy Flow (Solar · Battery · Grid · EV)** |

<details>
<summary><strong>📱 More screenshots (Server, Connections, Alerts & Mobile)</strong></summary>

| | |
|---|---|
| ![Server](docs/screenshots/server.jpg) | ![Alerts](docs/screenshots/alerts.jpg) |
| ![Connections](docs/screenshots/connections.jpg) | ![Mobile](docs/screenshots/mobile-home.jpg) |

</details>

---

## Configuration & Guides

<details>
<summary><strong>🌐 Remote access (Cloudflare Tunnel / Reverse Proxy)</strong></summary>

- Point your proxy or tunnel to `http://vigiarr:8080` (or `http://10.89.0.3:8080` using the full [docker-compose.yml](docker-compose.yml)).
- Set `VIGIARR_PUBLIC_URL=https://vigiarr.example.com` and `VIGIARR_TRUSTED_PROXIES=<proxy-ip>`.
- **Recommended:** add Cloudflare Access, Tailscale, or a VPN in front of remote access.

</details>

<details>
<summary><strong>⚙️ Environment variables</strong></summary>

| Variable | Default | Purpose |
|---|---|---|
| `VIGIARR_SECRET_KEY` | auto (`/data/secret.key`) | 32-byte base64 master encryption key. |
| `VIGIARR_PUBLIC_URL` | — | Public URL behind a reverse proxy or tunnel. |
| `VIGIARR_TRUSTED_PROXIES` | — | Trusted proxy IPs/CIDRs. |
| `VIGIARR_ADMIN_TOTP` | `true` | Require 2FA for admin (`false` for testing only). |
| `VIGIARR_SESSION_IDLE_DAYS` | `30` | Session inactivity expiration in days. |
| `VIGIARR_STACKS_DIR` | `/opt/stacks` | Compose projects folder. |
| `VIGIARR_LAN_CIDRS` | — | Extra networks treated as local LAN. |
| `VIGIARR_SSO_HEADER` | — | Optional trusted-proxy SSO username header (e.g. `Remote-User`). |
| `TZ` | `Europe/Madrid` | Time zone. |

</details>

<details>
<summary><strong>🔒 Security & Updating</strong></summary>

- **Security notice:** Mounting `/var/run/docker.sock` and `/` (read-only) is equivalent to host root access. Deploy only on a trusted server, keep 2FA enabled, and remove those mounts if you don't need Docker/disk management. See [SECURITY.md](SECURITY.md).
- **Updating:** run `docker compose pull && docker compose up -d`, or click **Update** on Vigiarr's own container in **Docker → Containers** (includes automatic rollback if startup fails).

</details>

<details>
<summary><strong>🛠️ Local development & Demo mode</strong></summary>

Requires **Node.js 22+**. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

```bash
npm ci
npm run build
npm test
VIGIARR_FAKE_DOCKER=1 VIGIARR_SECRET_KEY=$(openssl rand -base64 32) VIGIARR_DATA_DIR=./data node apps/server/dist/main.js
```

</details>

---

## License

Licensed under [AGPL-3.0-only](LICENSE). Independent open-source project not affiliated with Home Assistant, Docker, Jellyfin, Plex, the *arr projects, Glances, Open-Meteo, ntfy or Telegram.
