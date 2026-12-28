<p align="center">
  <img src="apps/web/public/vigiarr.png" alt="Vigiarr" width="84" />
</p>

<h1 align="center">Vigiarr</h1>

<p align="center">
  <strong>One self-hosted dashboard for your smart home, Docker server, media stack, cameras and automations.</strong><br/>
  Fast on desktop. Native-feeling on mobile. Ships as a single Docker container with SQLite.
</p>

**English** · [Español](README.es.md)

<p align="center">
  <img src="https://img.shields.io/badge/version-0.3.0-0ea5e9?style=flat-square" alt="Version 0.3.0" />
  <img src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker amd64 & arm64" />
  <img src="https://img.shields.io/badge/license-AGPL--3.0-10b981?style=flat-square" alt="License AGPL-3.0" />
  <img src="https://img.shields.io/badge/languages-EN%20%7C%20ES-6366f1?style=flat-square" alt="English and Spanish" />
</p>

![Vigiarr Home Dashboard](docs/screenshots/home.jpg)

---

## Why Vigiarr exists

**Vigiarr started out of real frustration.** Running a home server and a smart home meant jumping between half a dozen heavy, unstable, or mobile-unfriendly tools: every Docker manager was missing something essential, managing media requests and downloads from a phone was clunky, cameras in Home Assistant took too long to load, and every service lived in its own silo.

**Vigiarr** was built to solve that: one lightweight, responsive, actively evolving dashboard that brings **smart home, cameras, Docker, CI/CD, server health, media, alerts and automations** together in a single interface that feels great on both desktop and mobile.

---

<details>
<summary><strong>✨ Highlights & What Vigiarr Solves (click to expand)</strong></summary>

### 🐳 Complete Docker & CI/CD (nothing missing)
- **Containers without friction:** 3 views (tiles, cards, and sortable rows by name, stack, ports, IP, CPU, RAM & network), stack grouping with total CPU/RAM usage, browser terminal, live logs with search, error filter, timestamps, pause and `.log` download.
- **Volume file explorer & editor:** browse folders, create files and edit container configs directly from the UI without SSH.
- **Compose projects (`/opt/stacks`):** live-validated Compose editor, audited `.env` management and clean deploys (`build` + `up -d`, never `down -v`).
- **Developer-friendly CI/CD (`Docker → Deploys`):** clone and deploy from Git, hook up **Forgejo, GitHub, GitLab or CI webhooks**, or enable automatic polling (*Watch* for fast dev loops or *Scheduled* checks) with global deploy history.
- **1-click updates & housekeeping:** update containers (or Vigiarr itself with automatic rollback if startup fails), prune orphaned images/volumes and schedule automatic cleanup.

### 🏠 Fast, intuitive Smart Home
- **Clean floor & room organization:** lights, blinds, climate, garage doors, scenes and quick actions (*Turn off floor*, *All lights off*) without buried menus.
- **Cameras that actually load fast (native ONVIF + `go2rtc`):** network discovery, low-latency live video with audio, fullscreen mode, HD/SD stream swap, PTZ controls, native motion detection with **dynamic motion-length clip recording** (+5 s post-roll) and an **NVR clip history** with date filters — works even without Home Assistant.
- **Clear energy flow:** real-time solar, battery, grid and EV charger flows with daily/weekly stats and cost tracking.
- **Built-in free weather (Open-Meteo):** city picker with hourly and 7-day forecast — no API key or Home Assistant required.

### 🎬 Effortless Media from anywhere
- **Truly mobile-friendly:** browse recently added, trending, upcoming releases and calendar, search and request movies/shows in 1 tap with **Seerr**, and watch trailers smoothly.
- **Live downloads & library:** real-time queue for **Radarr, Sonarr and Transmission**, unified **Jellyfin or Plex** library, and **Cleanuparr** issue alerts.

### 🖥️ Server, Disks & External Uptime
- **Live host telemetry:** per-core CPU, RAM, GPU, network, disk I/O, temperatures and top processes (via Glances v4/v5 or direct host metrics).
- **Disks, RAID & SMART:** SMART health, 30-day temperature history, and manual or scheduled SMART/RAID checks running in isolated ephemeral containers.
- **External HTTP/HTTPS & SSL monitors:** track websites and external services with latency, 24 h uptime bars and TLS certificate expiration alerts.

### 🤖 Automations, Alerts & Interactive Telegram Bot
- **Visual + YAML rules with optional AI:** build home, energy and media automations — or describe them in plain language using **Ollama, OpenAI, Claude, Gemini, OpenRouter or OpenCode**.
- **Noise-free alerts:** unified alert center with automatic grouping, configurable grace periods and **Telegram + ntfy** push notifications with camera snapshots, posters and 1-tap action buttons.
- **Interactive Telegram `/menu` & daily summary:** check home/server/Docker status or trigger actions straight from Telegram, with separate Admin vs. Family routing, scheduled daily summaries and quiet hours with emergency bypass.

### ⚡ Fast, modular & secure out of the box
- **Single lightweight container:** SQLite (WAL mode) with built-in backups, native Brotli/Gzip compression, and a modular UI that only shows what you connect (Home Assistant is completely optional).
- **Built for phones & keyboards:** auto-hiding mobile navigation bar, customizable Home layout, global **`⌘K` / `Ctrl+K` Command Palette**, live Activity drawer, 7 themes (per-user selection) and **English / Spanish** UI.
- **Security first:** **Admin** (mandatory 2FA/TOTP, LAN-restricted initial setup) and **Family** roles, encrypted secrets, CSRF/SSRF/CSP hardening and audit logging.

</details>

---

## What it integrates

| Module | What you can do | Integrates with |
|---|---|---|
| **Home & Cameras** | Rooms with live state, lights, blinds, climate, solar/battery/grid energy flow, **native ONVIF cameras** (`go2rtc` live stream, PTZ, motion clip NVR), and **free Open-Meteo weather** (hourly + 7-day forecast) | Home Assistant, ONVIF (`go2rtc`), Open-Meteo |
| **Docker & CI/CD** | Containers (live logs with timestamps & `.log` download, terminal, volume file editor, 1-click update & rollback), Compose projects, **Git/Webhook auto-deploys**, orphaned space & networks | Docker Engine, Git, Forgejo, GitHub, GitLab |
| **Server & Uptime** | Real-time CPU/RAM/GPU/network, disks, RAID, SMART health, scheduled disk tests, and **external HTTP/HTTPS + SSL expiry monitors** | Direct Linux host (`/proc`, `/sys`), Glances (optional), `smartmontools` |
| **Media** | Recently added library, discovery, requests, live download queue and release calendar | Jellyfin, Plex, Seerr, Radarr, Sonarr, Transmission, Cleanuparr |
| **Automations** | Visual + YAML rule builder (triggers, conditions, waits, actions) with an optional **AI assistant** that drafts rules from plain language | Ollama, OpenAI, Claude, Gemini, OpenRouter, OpenCode |
| **Alerts & Bot** | Unified alert center, push alerts with 1-tap action buttons, **interactive Telegram `/menu` bot**, scheduled daily summary, quiet hours with emergency bypass | Telegram, ntfy |

```mermaid
flowchart LR
  User["Browser / Mobile / Telegram / ntfy"] <--> Vigiarr["Vigiarr (1 Container · SQLite + go2rtc)"]
  Vigiarr <--> Home["Home Assistant · ONVIF Cameras · Open-Meteo"]
  Vigiarr <--> Docker["Docker Engine · Compose (/opt/stacks) · Git CI/CD"]
  Vigiarr <--> Server["Host Metrics · RAID/SMART · HTTP/SSL Monitors"]
  Vigiarr <--> Media["Jellyfin/Plex · Seerr · Radarr/Sonarr · Transmission"]
```

---

## Screenshots

| | |
|---|---|
| ![Energy](docs/screenshots/energy.jpg) | ![Media](docs/screenshots/media.jpg) |
| **Energy flow (Solar · Battery · Grid · EV)** | **Media library, discovery & downloads** |
| ![Server](docs/screenshots/server.jpg) | ![Docker](docs/screenshots/docker.jpg) |
| **Server telemetry, RAID & SMART** | **Docker containers, stacks & updates** |
| ![Connections](docs/screenshots/connections.jpg) | ![Alerts](docs/screenshots/alerts.jpg) |
| **Connections & Weather** | **Alerts & push notifications** |

<p align="center">
  <img src="docs/screenshots/mobile-home.jpg" alt="Vigiarr on mobile" width="260" />
</p>

---

## Quick Start (2 minutes)

**Requirements:** Docker + Compose plugin (`amd64` or `arm64`). No `.env` file needed to get started.

### 1. Create `docker-compose.yml`

```yaml
services:
  vigiarr:
    image: ghcr.io/remussoare/vigiarr:latest   # pin a tag (e.g. :0.3) to control updates
    container_name: vigiarr
    restart: unless-stopped
    ports:
      - "0.0.0.0:8080:8080"
    environment:
      TZ: Europe/Madrid
      # VIGIARR_PUBLIC_URL: https://vigiarr.example.com   # only behind a tunnel / reverse proxy
      # VIGIARR_TRUSTED_PROXIES: 10.89.0.2                # IP of your proxy/cloudflared
    volumes:
      - vigiarr-data:/data
      - /opt/stacks:/opt/stacks             # created automatically on first start
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc/mdstat:/host/proc/mdstat:ro
      - /sys:/host/sys:ro
      - /:/host/root:ro,rslave
    networks:
      edge:
        ipv4_address: 10.89.0.3

  ntfy:                                     # optional: self-hosted push notifications
    image: binwiederhier/ntfy:v2.11.0
    container_name: ntfy
    restart: unless-stopped
    command: serve
    environment:
      NTFY_BASE_URL: http://localhost:8089
    volumes:
      - ntfy-cache:/var/cache/ntfy
    ports:
      - "127.0.0.1:8089:80"
    networks:
      - edge

volumes:
  vigiarr-data:
  ntfy-cache:

networks:
  edge:
    name: vigiarr-edge
    ipam:
      config:
        - subnet: 10.89.0.0/24
```

### 2. Start Vigiarr

```bash
docker compose pull && docker compose up -d
```

> [!TIP]
> **Zero manual folder setup:** on first start, Vigiarr automatically generates its encryption key in `/data/secret.key`, detects your Docker socket GID, and creates/prepares `/opt/stacks` with the right permissions.

### 3. First-time setup (from your local network)

1. Open **`http://YOUR-SERVER-IP:8080`** from your LAN or VPN (initial setup & 2FA enrollment are restricted to your local network for security).
2. Create your administrator account and scan the 2FA QR code.
3. Go to **Settings → Connections** and connect only the services you use (Home Assistant, Media, Glances, Open-Meteo city, AI provider). Menu sections appear automatically as soon as they are connected.

> [!WARNING]
> **Security notice:** Mounting `/var/run/docker.sock` and `/` (read-only) gives Vigiarr Docker and disk visibility, which is equivalent to **root access on the host**. Deploy only on a trusted server, keep 2FA enabled, and protect remote access with an extra layer (Cloudflare Access, VPN, Tailscale). If you do not need Docker or disk management, simply remove those volume lines from `docker-compose.yml`. See [SECURITY.md](SECURITY.md) to report vulnerabilities.

---

## Guides & Configuration

<details>
<summary><strong>🌐 Remote access (Cloudflare Tunnel / Reverse Proxy)</strong></summary>

- Point your tunnel or proxy to `http://10.89.0.3:8080` (`VIGIARR_IP`).
- Place `cloudflared` (or your reverse proxy) on the `vigiarr-edge` network and set its IP in `VIGIARR_TRUSTED_PROXIES` (default `10.89.0.2`) so Vigiarr sees real client IPs.
- Set `VIGIARR_PUBLIC_URL=https://vigiarr.example.com` (required behind a proxy/tunnel and used by notification action buttons).
- **Recommended:** put **Cloudflare Access** (or Tailscale/VPN) in front of the tunnel as a second layer, especially for `family` accounts.

</details>

<details>
<summary><strong>⚙️ All environment variables</strong></summary>

| Variable | Required | Purpose |
|---|---|---|
| `VIGIARR_SECRET_KEY` | No | 32-byte base64 master key. Auto-generated in `/data/secret.key` if omitted. |
| `VIGIARR_PUBLIC_URL` | With tunnel | Public URL (e.g. `https://vigiarr.example.com`). |
| `VIGIARR_TRUSTED_PROXIES` | With tunnel | Trusted proxy IPs/CIDRs (e.g. `10.89.0.2`). |
| `VIGIARR_ADMIN_TOTP` | No | Require 2FA for admin (`true` by default; `false` for testing only). |
| `VIGIARR_SESSION_IDLE_DAYS` | No | Session inactivity timeout in days (default `30`). |
| `VIGIARR_LAN_CIDRS` | No | Extra networks treated as "home" (e.g. global IPv6). |
| `VIGIARR_STACKS_DIR` | No | Compose projects folder (default `/opt/stacks`). |
| `VIGIARR_OFFLINE` | No | Set `1` to disable external icon downloads. |
| `VIGIARR_TAG` | No | Docker image tag used in `docker-compose.yml` (default `latest`). |
| `TZ` | No | Time zone (e.g. `Europe/Madrid`). |

</details>

<details>
<summary><strong>📦 Compose Projects & Git CI/CD (<code>/opt/stacks</code>)</strong></summary>

- Every subfolder inside `/opt/stacks` containing `compose.yaml` or `docker-compose.yml` is discovered automatically as a project.
- **No manual setup:** the container creates and takes ownership of `/opt/stacks` automatically on startup.
- **CI/CD Deploys (`Docker → Deploys`):** create projects directly from a Git repository, trigger automatic deploys via **Forgejo / GitHub / GitLab webhooks**, or enable Watch/Scheduled polling.

</details>

<details>
<summary><strong>🔔 Push Notifications (Telegram & ntfy)</strong></summary>

Configure channels in **Settings → Alerts → Channels**:

- **Telegram:** create a bot with **@BotFather**, send `/start` to your bot, get your Chat ID via **@userinfobot**, and paste both in Vigiarr. Supports dual routing (Admin vs. Family group), interactive `/menu` commands, 1-tap alert action buttons, and scheduled daily summaries.
- **ntfy:** works with `https://ntfy.sh` or the bundled self-hosted `ntfy` container in `docker-compose.yml`.
- **Quiet hours:** silence minor alerts at night while letting critical emergencies (fire, water leak, disk/RAID failure) bypass immediately.

</details>

<details>
<summary><strong>🖥️ Server: Glances, SMART & Container Labels</strong></summary>

- **Glances (optional):** point **Settings → Connections** to your Glances URL (`http://SERVER-IP:61208`, API v4 & v5 supported). If Glances does not expose SMART, Vigiarr reads SMART directly every 6 h with `smartctl` without waking sleeping disks.
- **Optional container labels:** `vigiarr.url` (custom "Open" link), `vigiarr.icon` (custom icon), `vigiarr.hide=true` (hide container).
- **Icons:** fetched from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) and cached locally in `/data/icons`.

</details>

<details>
<summary><strong>🔄 Updating (CLI or 1-click from the UI)</strong></summary>

**Via CLI:**
```bash
docker compose pull && docker compose up -d
```

**From the panel:** open Vigiarr's own container card in **Docker → Containers** and click **Update**. An ephemeral helper container performs the swap and automatically rolls back if the new version fails to start.

</details>

---

## Development

Requirements: **Node.js 22+**. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

```bash
npm ci
npm run build         # builds shared, web and server
npm test              # runs all unit & integration tests
VIGIARR_FAKE_DOCKER=1 VIGIARR_SECRET_KEY=$(openssl rand -base64 32) VIGIARR_DATA_DIR=./data node apps/server/dist/main.js
```

> `VIGIARR_FAKE_DOCKER=1` launches a full local demo with simulated Docker, Glances, RAID and Home Assistant (never use in production).

---

## License

Vigiarr is free software licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

Vigiarr is an independent project and is not affiliated with Home Assistant, Docker, Jellyfin, Plex, the *arr projects, Cleanuparr, Glances, Open-Meteo, ntfy, Telegram or any AI provider.
