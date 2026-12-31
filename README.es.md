<p align="center">
  <img src="apps/web/public/vigiarr.png" alt="Vigiarr" width="80" />
</p>

<h1 align="center">Vigiarr</h1>

<p align="center">
  <strong>Un solo panel self-hosted para tu domótica, multimedia, servidor Docker, cámaras y automatizaciones.</strong><br/>
  Rápido en escritorio. Fluido en móvil. Un único contenedor Docker con SQLite.
</p>

[English](README.md) · **Español**

<p align="center">
  <img src="https://img.shields.io/badge/version-0.4.0-0ea5e9?style=flat-square" alt="Versión 0.4.0" />
  <img src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker amd64 y arm64" />
  <img src="https://img.shields.io/badge/license-AGPL--3.0-10b981?style=flat-square" alt="Licencia AGPL-3.0" />
  <img src="https://img.shields.io/badge/languages-EN%20%7C%20ES-6366f1?style=flat-square" alt="Inglés y Español" />
</p>

![Demo de Vigiarr](docs/demo.gif)

---

## Inicio rápido (1 minuto)

No hace falta archivo `.env` ni crear carpetas a mano. Guarda esto como `docker-compose.yml`:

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
      - /opt/stacks:/opt/stacks                  # Proyectos Compose (se crea solo)
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc/mdstat:/host/proc/mdstat:ro
      - /sys:/host/sys:ro
      - /:/host/root:ro,rslave                   # Métricas directas del host (sin Glances)

volumes:
  vigiarr-data:
```

Arráncalo:

```bash
docker compose up -d
```

Abre **`http://IP-DE-TU-SERVIDOR:8080`** desde tu red local, crea tu cuenta de administrador (con 2FA incluido) y conecta solo los servicios que uses en **Ajustes → Conexiones** (todo es opcional; Home Assistant no es obligatorio).

> [!NOTE]
> ¿Necesitas `ntfy` incluido o acceso por proxy inverso / Cloudflare Tunnel? Mira el [docker-compose.yml](docker-compose.yml) completo y las guías de abajo.

---

## Por qué existe Vigiarr

Gestionar un servidor doméstico y la domótica suele obligar a saltar entre media docena de apps pesadas o incómodas en el móvil. **Vigiarr** reúne **Inicio, Multimedia, Docker y CI/CD, Cámaras ONVIF, Servidor, Uptime y Automatizaciones** en un solo contenedor ligero pensado para escritorio y móvil.

| Módulo | Qué puedes hacer | Conecta con |
|---|---|---|
| **Casa y Cámaras** | Habitaciones, luces, persianas, clima, flujo solar/batería/red con tarifas dinámicas, **cámaras ONVIF nativas** (directo `go2rtc`, pantalla completa, PTZ, clips favoritos, grabación dinámica por movimiento) y **clima gratuito** | Home Assistant, ONVIF (`go2rtc`), Open-Meteo |
| **Multimedia** | Recién añadidos, descubrimiento, solicitudes multi-usuario y aprobaciones, tráilers, cola de descargas en vivo (MB/velocidad/ETA) y calendario | Jellyfin, Plex, Seerr, Radarr, Sonarr, Prowlarr, Transmission, qBittorrent, SABnzbd, Cleanuparr |
| **Docker y CI/CD** | Contenedores (progreso MB al descargar imágenes, logs + `.log`, terminal, editor de volúmenes online/offline, detección de puertos ocupados, plantillas 1-clic y rollback), proyectos Compose y **auto-despliegues Git/Webhooks/OCI con cola en vivo** | Docker Engine, Git, Forgejo, GitHub, GitLab, Traefik / Caddy |
| **Servidor, Vault y Red** | CPU/RAM/GPU/procesos/red directos del host Linux, discos, RAID, tests SMART, **Uptime 2.0 (HTTP/TCP/SSL/SLA)**, **copias cifradas Vigiarr Vault**, **Tailscale automático (Docker)** y **Wake-on-LAN** | Host Linux directo (`/proc`, `/sys`), Tailscale (Docker), Local/NAS, WebDAV, S3/R2/MinIO, Glances (opcional), `smartmontools` |
| **Automatizaciones y Bot** | Reglas visuales y YAML (con asistente IA y diagnóstico de logs), avisos unificados, **Web Push nativo PWA**, **bot interactivo `/menu` en Telegram** y resúmenes diarios | Telegram, Web Push (VAPID), ntfy, Ollama, OpenAI, Claude, Gemini, OpenRouter |

<details>
<summary><strong>✨ Puntos fuertes al detalle (pulsa para desplegar)</strong></summary>

- **Docker y CI/CD sin carencias:** plantillas en 1 clic, detección del contenedor que ocupa un puerto, explorador/editor de volúmenes online y offline, progreso en MB/velocidad al descargar imágenes, rollback en 1 clic con healthcheck, panel en vivo de cola de despliegues e importación desde Traefik/Caddy.
- **Copias cifradas Vigiarr Vault:** copias programadas en `.vgbk` (AES-256-GCM) de SQLite, `/opt/stacks` y volúmenes Docker hacia Local/NAS, WebDAV o S3/R2/MinIO con verificación y rotación.
- **Cámaras rápidas y NVR:** descubrimiento ONVIF, directo `go2rtc` con audio, pantalla completa, cambio HD/SD, PTZ, grabación dinámica mientras dure el movimiento (+5 s), clips favoritos y automatizaciones para armar/desarmar cámaras de interior.
- **PWA instalable y móvil:** app instalable con notificaciones Web Push nativas (VAPID), Passkeys (WebAuthn), invitaciones QR para familia, permisos granulares (RBAC), buscador `⌘K` / `Ctrl+K`, 7 temas e interfaz en Español / Inglés.
- **Seguridad de serie:** roles Admin (2FA TOTP obligatorio y setup restringido a red local), SSO opcional tras proxy de confianza (`VIGIARR_SSO_HEADER`), secretos cifrados, protección SSRF/CSRF/CSP y registro de auditoría.

</details>

---

## Capturas

| | |
|---|---|
| ![Inicio](docs/screenshots/home.jpg) | ![Multimedia](docs/screenshots/media.jpg) |
| **Portada** | **Multimedia, descubrimiento y descargas** |
| ![Docker](docs/screenshots/docker.jpg) | ![Energía](docs/screenshots/energy.jpg) |
| **Docker y stacks** | **Flujo de energía (Solar · Batería · Red · Coche)** |

<details>
<summary><strong>📱 Más capturas (Servidor, Conexiones, Avisos y Móvil)</strong></summary>

| | |
|---|---|
| ![Servidor](docs/screenshots/server.jpg) | ![Avisos](docs/screenshots/alerts.jpg) |
| ![Conexiones](docs/screenshots/connections.jpg) | ![Móvil](docs/screenshots/mobile-home.jpg) |

</details>

---

## Configuración y guías

<details>
<summary><strong>🌐 Acceso remoto (Cloudflare Tunnel / Proxy inverso)</strong></summary>

- Apunta tu proxy o túnel a `http://vigiarr:8080` (o `http://10.89.0.3:8080` usando el [docker-compose.yml](docker-compose.yml) completo).
- Define `VIGIARR_PUBLIC_URL=https://vigiarr.example.com` y `VIGIARR_TRUSTED_PROXIES=<ip-del-proxy>`.
- **Recomendado:** protege el acceso externo con Cloudflare Access, Tailscale o VPN.

</details>

<details>
<summary><strong>⚙️ Variables de entorno</strong></summary>

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `VIGIARR_SECRET_KEY` | auto (`/data/secret.key`) | Clave maestra base64 de 32 bytes. |
| `VIGIARR_PUBLIC_URL` | — | URL pública tras proxy inverso o túnel. |
| `VIGIARR_TRUSTED_PROXIES` | — | IPs/CIDRs de proxies de confianza. |
| `VIGIARR_ADMIN_TOTP` | `true` | Exige 2FA al admin (`false` solo para pruebas). |
| `VIGIARR_SESSION_IDLE_DAYS` | `30` | Caducidad de sesiones inactivas en días. |
| `VIGIARR_STACKS_DIR` | `/opt/stacks` | Carpeta de proyectos Compose. |
| `VIGIARR_LAN_CIDRS` | — | Redes extra consideradas locales. |
| `VIGIARR_SSO_HEADER` | — | Cabecera SSO opcional tras proxy de confianza (ej. `Remote-User`). |
| `TZ` | `Europe/Madrid` | Zona horaria. |

</details>

<details>
<summary><strong>🔒 Seguridad y actualizaciones</strong></summary>

- **Aviso de seguridad:** montar `/var/run/docker.sock` y `/` (solo lectura) equivale a acceso root en el host. Despliégalo solo en servidores de confianza, mantén el 2FA activo y quita esos montajes si no necesitas gestionar Docker o discos. Consulta [SECURITY.md](SECURITY.md).
- **Actualizar:** ejecuta `docker compose pull && docker compose up -d`, o pulsa **Actualizar** en el propio contenedor de Vigiarr desde **Docker → Contenedores** (con rollback automático si falla).

</details>

<details>
<summary><strong>🛠️ Desarrollo local y modo demo</strong></summary>

Requiere **Node.js 22+**. Consulta [CONTRIBUTING.md](CONTRIBUTING.md) y [CHANGELOG.md](CHANGELOG.md).

```bash
npm ci
npm run build
npm test
VIGIARR_FAKE_DOCKER=1 VIGIARR_SECRET_KEY=$(openssl rand -base64 32) VIGIARR_DATA_DIR=./data node apps/server/dist/main.js
```

</details>

---

## Licencia

Software libre bajo licencia [AGPL-3.0-only](LICENSE). Proyecto independiente sin afiliación con Home Assistant, Docker, Jellyfin, Plex, los proyectos *arr, Glances, Open-Meteo, ntfy ni Telegram.
