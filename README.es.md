<p align="center">
  <img src="apps/web/public/vigiarr.png" alt="Vigiarr" width="84" />
</p>

<h1 align="center">Vigiarr</h1>

<p align="center">
  <strong>Un único panel autoalojado para tu casa domótica, servidor Docker, multimedia, cámaras y automatizaciones.</strong><br/>
  Rápido en escritorio. Fluido en móvil. Todo en un solo contenedor Docker con SQLite.
</p>

[English](README.md) · **Español**

<p align="center">
  <img src="https://img.shields.io/badge/versión-0.3.0-0ea5e9?style=flat-square" alt="Versión 0.3.0" />
  <img src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker amd64 y arm64" />
  <img src="https://img.shields.io/badge/licencia-AGPL--3.0-10b981?style=flat-square" alt="Licencia AGPL-3.0" />
  <img src="https://img.shields.io/badge/idiomas-ES%20%7C%20EN-6366f1?style=flat-square" alt="Español e Inglés" />
</p>

![Inicio de Vigiarr](docs/screenshots/home.jpg)

---

## ¿Por qué nació Vigiarr?

**Vigiarr nació por necesidad real.** Al gestionar un servidor doméstico y una casa conectada, el día a día acababa repartido entre media docena de aplicaciones pesadas, inestables o incómodas desde el móvil: en cada gestor de Docker siempre faltaba alguna herramienta clave, gestionar descargas y peticiones multimedia desde el teléfono era engorroso, las cámaras en Home Assistant tardaban demasiado en cargar y cada servicio vivía aislado del resto.

**Vigiarr** es la respuesta a esa frustración: un único panel ligero, fluido y en evolución constante que reúne **casa, cámaras, Docker, CI/CD, servidor, multimedia, avisos y automatizaciones** en una sola interfaz pensada tanto para escritorio como para el móvil.

---

<details>
<summary><strong>✨ Puntos fuertes de Vigiarr (pulsa para desplegar)</strong></summary>

### 🐳 Docker y CI/CD (todo lo que echabas en falta)
- **Contenedores sin límites:** 3 vistas (baldosas, tarjetas y filas ordenables por nombre, stack, puertos, IP, CPU, RAM y red), agrupación por stack con totales de consumo, terminal interactiva en navegador, logs en tiempo real con búsqueda, filtro de errores, horas, pausa y descarga `.log`.
- **Explorador y editor de volúmenes:** navega, crea carpetas y edita archivos de configuración dentro de los volúmenes montados de cualquier contenedor sin abrir SSH.
- **Proyectos Compose (`/opt/stacks`):** editor con validación en vivo, gestión de `.env` con auditoría y despliegue limpio (`build` + `up -d`, nunca `down -v`).
- **Despliegues CI/CD para developers (`Docker → Despliegues`):** clona y despliega proyectos desde Git, conecta **webhooks** de Forgejo, GitHub, GitLab o CI, o activa comprobación automática (*Vigilar* para desarrollo rápido o *Automático* programado) con historial global.
- **Actualización en 1 clic y mantenimiento:** actualiza contenedores (o el propio Vigiarr con rollback automático si algo falla), limpia imágenes/volúmenes huérfanos y programa limpieza automática.

### 🏠 Casa domótica rápida e intuitiva
- **Organizada por plantas y habitaciones:** luces, persianas, clima, puertas de garaje, escenas y acciones rápidas (*Apagar planta*, *Apagar todas*) sin menús laberínticos.
- **Cámaras que cargan al instante (ONVIF nativo + `go2rtc`):** descubre cámaras IP en tu red con directo de baja latencia, audio, pantalla completa, cambio HD/SD, control PTZ, detección de movimiento nativa con **grabación dinámica mientras dure el movimiento** (+5 s de cola) e **historial NVR de clips** con filtro por fecha — sin depender de Home Assistant.
- **Energía clara:** flujo solar, batería, red eléctrica y cargador de coche (EV) con métricas en tiempo real y evolución diaria/semanal.
- **Clima integrado gratuito (Open-Meteo):** selector de ciudad y previsión por horas y 7 días, sin API keys ni Home Assistant.

### 🎬 Multimedia fácil desde cualquier sitio
- **Gestión móvil real:** explora recién añadidos, tendencias, próximos estrenos y calendario, busca y solicita películas o series en 1 toque con **Seerr**, y reproduce tráilers sin fricción.
- **Control total de descargas:** cola en tiempo real de **Radarr, Sonarr y Transmission**, biblioteca unificada de **Jellyfin o Plex**, y avisos de **Cleanuparr**.

### 🖥️ Servidor, discos y uptime bajo control
- **Telemetría en vivo:** CPU por núcleo, RAM, GPU, red, lectura/escritura, temperaturas y procesos (con Glances v4/v5 o lectura directa del host).
- **Salud de discos y RAID:** lectura SMART, historial de temperaturas de 30 días y tests SMART/RAID manuales o programados en contenedores efímeros aislados.
- **Monitores externos HTTP/HTTPS + SSL:** vigila webs y servicios externos con latencia, barras de disponibilidad 24 h y alertas antes de que caduque el certificado TLS.

### 🤖 Automatizaciones, avisos y Telegram interactivo
- **Reglas visuales o YAML + asistente IA opcional:** crea automatizaciones de casa, energía y descargas o descríbelas en lenguaje natural con **Ollama, OpenAI, Claude, Gemini, OpenRouter u OpenCode**.
- **Avisos sin falsas alarmas:** centro de avisos unificado con agrupación automática, periodos de gracia configurables y notificaciones push por **Telegram y ntfy** con fotos, carátulas y botones de acción de 1 toque.
- **Bot `/menu` en Telegram y resumen diario:** consulta el estado de tu casa, servidor y contenedores o ejecuta acciones desde el propio chat, con enrutado separado (Admin vs. grupo familiar), resumen diario programado y horas de silencio con bypass de emergencias.

### ⚡ Fluido, modular y seguro de serie
- **Un solo contenedor ligero:** base de datos SQLite (WAL) con backups integrados, compresión nativa Brotli/Gzip y solo muestra las secciones que tengas conectadas (Home Assistant es totalmente opcional).
- **Pensado para móvil y teclado:** barra inferior que se oculta suavemente al hacer scroll, portada personalizable, buscador rápido global **`⌘K` / `Ctrl+K`**, centro de Actividad en vivo, 7 temas visuales (cada usuario elige el suyo) e interfaz en **Español e Inglés**.
- **Seguridad real:** roles **Administrador** (2FA TOTP obligatorio y configuración inicial restringida a red local) y **Familia**, claves cifradas, protección CSRF/SSRF/CSP y registro de auditoría.

</details>

---

## Qué integra

| Módulo | Qué puedes hacer | Conecta con |
|---|---|---|
| **Casa y Cámaras** | Habitaciones en vivo, luces, persianas, clima, flujo de energía (solar/batería/red/coche), **cámaras ONVIF nativas** (directo `go2rtc`, PTZ, historial NVR de clips) y **clima gratuito Open-Meteo** (por horas y 7 días) | Home Assistant, ONVIF (`go2rtc`), Open-Meteo |
| **Docker y CI/CD** | Contenedores (logs con horas y descarga `.log`, terminal, editor de archivos en volúmenes, actualizar y volver atrás en 1 clic), proyectos Compose, **despliegues automáticos desde Git/webhooks**, espacio huérfano y redes | Docker Engine, Git, Forgejo, GitHub, GitLab |
| **Servidor y Uptime** | CPU/RAM/GPU/red en tiempo real, discos, RAID, salud SMART, tests programados y **monitores externos HTTP/HTTPS + caducidad SSL** | Host Linux directo (`/proc`, `/sys`), Glances (opcional), `smartmontools` |
| **Multimedia** | Recién añadidos, descubrimiento, solicitudes, descargas en vivo y calendario de estrenos | Jellyfin, Plex, Seerr, Radarr, Sonarr, Transmission, Cleanuparr |
| **Automatizaciones** | Editor visual y YAML (disparadores, condiciones, esperas y acciones) con **asistente de IA opcional** que redacta reglas en lenguaje natural | Ollama, OpenAI, Claude, Gemini, OpenRouter, OpenCode |
| **Avisos y Bot** | Centro de avisos, notificaciones push con botones de 1 toque, **bot interactivo `/menu` en Telegram**, resumen diario programado y horas de silencio con bypass de emergencias | Telegram, ntfy |

```mermaid
flowchart LR
  Usuario["Navegador / Móvil / Telegram / ntfy"] <--> Vigiarr["Vigiarr (1 Contenedor · SQLite + go2rtc)"]
  Vigiarr <--> Casa["Home Assistant · Cámaras ONVIF · Open-Meteo"]
  Vigiarr <--> Docker["Docker Engine · Compose (/opt/stacks) · Git CI/CD"]
  Vigiarr <--> Servidor["Métricas Host · RAID/SMART · Monitores HTTP/SSL"]
  Vigiarr <--> Media["Jellyfin/Plex · Seerr · Radarr/Sonarr · Transmission"]
```

---

## Capturas de pantalla

| | |
|---|---|
| ![Energía](docs/screenshots/energy.jpg) | ![Multimedia](docs/screenshots/media.jpg) |
| **Energía (Solar · Batería · Red · Coche)** | **Biblioteca, descubrimiento y descargas** |
| ![Servidor](docs/screenshots/server.jpg) | ![Docker](docs/screenshots/docker.jpg) |
| **Servidor, discos RAID y salud SMART** | **Contenedores Docker, stacks y actualizaciones** |
| ![Conexiones](docs/screenshots/connections.jpg) | ![Avisos](docs/screenshots/alerts.jpg) |
| **Conexiones y Clima** | **Avisos y notificaciones push** |

<p align="center">
  <img src="docs/screenshots/mobile-home.jpg" alt="Vigiarr en móvil" width="260" />
</p>

---

## Instalación rápida (2 minutos)

**Requisitos:** Docker con el plugin Compose (`amd64` o `arm64`). No hace falta crear ningún `.env` para empezar.

### 1. Crea `docker-compose.yml`

```yaml
services:
  vigiarr:
    image: ghcr.io/remussoare/vigiarr:latest   # fija una etiqueta (p. ej. :0.3) para controlar actualizaciones
    container_name: vigiarr
    restart: unless-stopped
    ports:
      - "0.0.0.0:8080:8080"
    environment:
      TZ: Europe/Madrid
      # VIGIARR_PUBLIC_URL: https://vigiarr.example.com   # solo tras túnel o proxy inverso
      # VIGIARR_TRUSTED_PROXIES: 10.89.0.2                # IP de tu proxy / cloudflared
    volumes:
      - vigiarr-data:/data
      - /opt/stacks:/opt/stacks             # se crea automáticamente al arrancar
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc/mdstat:/host/proc/mdstat:ro
      - /sys:/host/sys:ro
      - /:/host/root:ro,rslave
    networks:
      edge:
        ipv4_address: 10.89.0.3

  ntfy:                                     # opcional: notificaciones push propias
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

### 2. Arranca Vigiarr

```bash
docker compose pull && docker compose up -d
```

> [!TIP]
> **Sin carpetas manuales:** en el primer arranque, Vigiarr genera automáticamente su clave de cifrado en `/data/secret.key`, detecta el grupo del socket de Docker y crea y prepara `/opt/stacks` con los permisos correctos.

### 3. Primer acceso (desde tu red local)

1. Abre **`http://IP-DE-TU-SERVIDOR:8080`** desde tu red local o VPN (el alta inicial y el 2FA están restringidos a tu red local por seguridad).
2. Crea tu usuario administrador y escanea el QR de doble factor.
3. Entra en **Ajustes → Conexiones** y añade solo los servicios que uses (Home Assistant, Multimedia, Glances, ciudad de Open-Meteo, proveedor IA). Las secciones del menú aparecen automáticamente al conectarlas.

> [!WARNING]
> **Aviso de seguridad:** Montar `/var/run/docker.sock` y `/` (solo lectura) permite gestionar Docker y leer discos, lo que equivale a **acceso root en el servidor**. Instálalo solo en un equipo de confianza, mantén el 2FA activado y protege el acceso externo con una capa extra (Cloudflare Access, VPN, Tailscale). Si no necesitas gestionar Docker ni discos, elimina esas líneas de `volumes` en `docker-compose.yml`. Consulta [SECURITY.md](SECURITY.md) para reportar vulnerabilidades.

---

## Guías y configuración avanzada

<details>
<summary><strong>🌐 Acceso remoto (Cloudflare Tunnel / Proxy inverso)</strong></summary>

- Apunta tu túnel o proxy a `http://10.89.0.3:8080` (`VIGIARR_IP`).
- Conecta `cloudflared` (o tu proxy inverso) a la red `vigiarr-edge` y pon su IP en `VIGIARR_TRUSTED_PROXIES` (por defecto `10.89.0.2`) para que Vigiarr vea la IP real del cliente.
- Define `VIGIARR_PUBLIC_URL=https://vigiarr.example.com` (obligatoria tras túnel/proxy y usada por los botones de notificaciones).
- **Recomendado:** activa **Cloudflare Access** (o Tailscale/VPN) delante del túnel como segunda barrera, especialmente para cuentas `family`.

</details>

<details>
<summary><strong>⚙️ Todas las variables de entorno</strong></summary>

| Variable | Obligatoria | Para qué sirve |
|---|---|---|
| `VIGIARR_SECRET_KEY` | No | Clave maestra (32 bytes base64). Si se omite, se genera en `/data/secret.key`. |
| `VIGIARR_PUBLIC_URL` | Con túnel | URL pública (p. ej. `https://vigiarr.example.com`). |
| `VIGIARR_TRUSTED_PROXIES` | Con túnel | IPs/CIDR de proxies de confianza (p. ej. `10.89.0.2`). |
| `VIGIARR_ADMIN_TOTP` | No | Doble factor obligatorio para admin (`true` por defecto; `false` solo pruebas). |
| `VIGIARR_SESSION_IDLE_DAYS` | No | Días de inactividad antes de caducar una sesión (por defecto `30`). |
| `VIGIARR_LAN_CIDRS` | No | Redes extra consideradas «casa» (p. ej. IPv6 global). |
| `VIGIARR_STACKS_DIR` | No | Carpeta de proyectos Compose (por defecto `/opt/stacks`). |
| `VIGIARR_OFFLINE` | No | `1` para no descargar iconos externos de Internet. |
| `VIGIARR_TAG` | No | Etiqueta de la imagen en `docker-compose.yml` (`latest` por defecto). |
| `TZ` | No | Zona horaria (p. ej. `Europe/Madrid`). |

</details>

<details>
<summary><strong>📦 Proyectos Compose y CI/CD desde Git (<code>/opt/stacks</code>)</strong></summary>

- Cada subcarpeta dentro de `/opt/stacks` con `compose.yaml` o `docker-compose.yml` se detecta automáticamente como proyecto.
- **Sin crear nada a mano:** el contenedor crea y ajusta los permisos de `/opt/stacks` automáticamente al arrancar.
- **Despliegues CI/CD (`Docker → Despliegues`):** crea proyectos directamente desde un repositorio Git, despliega automáticamente con **webhooks de Forgejo / GitHub / GitLab**, o activa la comprobación periódica (Vigilar / Automático).

</details>

<details>
<summary><strong>🔔 Notificaciones push (Telegram y ntfy)</strong></summary>

Configura tus canales en **Ajustes → Alertas → Canales**:

- **Telegram:** crea un bot con **@BotFather**, envíale `/start`, obtén tu Chat ID con **@userinfobot** y pega ambos datos en Vigiarr. Soporta enrutado dual (Admin vs. grupo familiar), bot interactivo con `/menu`, botones de acción de 1 toque y resumen diario programado.
- **ntfy:** compatible con `https://ntfy.sh` o con el contenedor `ntfy` incluido en `docker-compose.yml`.
- **Horas de silencio:** silencia avisos menores por la noche dejando pasar siempre las emergencias críticas (fuego, fuga de agua, fallo de disco/RAID).

</details>

<details>
<summary><strong>🖥️ Servidor: Glances, SMART y etiquetas Docker</strong></summary>

- **Glances (opcional):** añade su URL en **Ajustes → Conexiones** (`http://IP-SERVIDOR:61208`, compatible con API v4 y v5). Si Glances no aporta SMART, Vigiarr lo lee directamente cada 6 h con `smartctl` sin despertar discos en reposo.
- **Etiquetas opcionales en contenedores:** `vigiarr.url` (enlace «Abrir» personalizado), `vigiarr.icon` (icono propio), `vigiarr.hide=true` (ocultar contenedor).
- **Iconos:** se descargan de [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) y se guardan localmente en `/data/icons`.

</details>

<details>
<summary><strong>🔄 Actualizar (por terminal o en 1 clic desde el panel)</strong></summary>

**Por terminal:**
```bash
docker compose pull && docker compose up -d
```

**Desde el panel:** abre la ficha del propio contenedor Vigiarr en **Docker → Contenedores** y pulsa **Actualizar**. Un contenedor auxiliar efímero realiza el intercambio y vuelve automáticamente atrás si la nueva versión falla al arrancar.

</details>

---

## Desarrollo

Requisitos: **Node.js 22+**. Consulta [CONTRIBUTING.md](CONTRIBUTING.md) y [CHANGELOG.md](CHANGELOG.md).

```bash
npm ci
npm run build         # compila shared, web y server
npm test              # ejecuta todos los tests unitarios y de integración
VIGIARR_FAKE_DOCKER=1 VIGIARR_SECRET_KEY=$(openssl rand -base64 32) VIGIARR_DATA_DIR=./data node apps/server/dist/main.js
```

> `VIGIARR_FAKE_DOCKER=1` arranca una demo local completa con Docker, Glances, RAID y Home Assistant simulados (nunca usar en producción).

---

## Licencia

Vigiarr es software libre bajo licencia [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

Vigiarr es un proyecto independiente y no está afiliado con Home Assistant, Docker, Jellyfin, Plex, los proyectos *arr, Cleanuparr, Glances, Open-Meteo, ntfy, Telegram ni ningún proveedor de IA.
