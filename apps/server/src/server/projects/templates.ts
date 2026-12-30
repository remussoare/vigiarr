import { randomBytes } from 'node:crypto';

export type TemplateCategory = 'media' | 'network' | 'security' | 'ai' | 'home';

export interface TemplatePortSpec {
  key: string;
  label: string;
  defaultPort: number;
  proto: 'tcp' | 'udp';
}

export interface TemplateEnvSpec {
  key: string;
  label: string;
  defaultValue?: string;
  secret?: boolean;
  generateHexBytes?: number;
}

export interface StackTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  icon: string;
  descriptionEs: string;
  descriptionEn: string;
  defaultPorts: TemplatePortSpec[];
  envVars: TemplateEnvSpec[];
  composeYaml: string;
}

export const STACK_TEMPLATES: StackTemplate[] = [
  {
    id: 'jellyfin',
    name: 'Jellyfin',
    category: 'media',
    icon: 'jellyfin',
    descriptionEs: 'Servidor multimedia libre para películas, series y música con transcodificación.',
    descriptionEn: 'Open-source media server for movies, TV shows and music with transcoding.',
    defaultPorts: [
      { key: 'JELLYFIN_PORT', label: 'Web UI (HTTP)', defaultPort: 8096, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
      { key: 'PUID', label: 'PUID', defaultValue: '1000' },
      { key: 'PGID', label: 'PGID', defaultValue: '1000' },
      { key: 'MEDIA_DIR', label: 'Media directory', defaultValue: '/srv/media' },
    ],
    composeYaml: `services:
  jellyfin:
    image: lscr.io/linuxserver/jellyfin:latest
    container_name: jellyfin
    environment:
      - PUID=\${PUID:-1000}
      - PGID=\${PGID:-1000}
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./config:/config
      - \${MEDIA_DIR:-/srv/media}:/data/media:ro
    ports:
      - "\${JELLYFIN_PORT:-8096}:8096"
    restart: unless-stopped
`,
  },
  {
    id: 'seerr',
    name: 'Jellyseerr / Seerr',
    category: 'media',
    icon: 'jellyseerr',
    descriptionEs: 'Portal de peticiones de películas y series para tu familia conectado a Jellyfin, Radarr y Sonarr.',
    descriptionEn: 'Movie and TV request portal for your family connected to Jellyfin, Radarr and Sonarr.',
    defaultPorts: [
      { key: 'SEERR_PORT', label: 'Web UI', defaultPort: 5055, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
    ],
    composeYaml: `services:
  seerr:
    image: fallenbagel/jellyseerr:latest
    container_name: jellyseerr
    environment:
      - TZ=\${TZ:-Europe/Madrid}
      - LOG_LEVEL=info
    volumes:
      - ./config:/app/config
    ports:
      - "\${SEERR_PORT:-5055}:5055"
    restart: unless-stopped
`,
  },
  {
    id: 'arr-stack',
    name: 'Arr Stack (Radarr + Sonarr + Prowlarr + qBittorrent)',
    category: 'media',
    icon: 'sonarr',
    descriptionEs: 'Suite completa de automatización multimedia: Radarr, Sonarr, Prowlarr y qBittorrent listos en red compartida.',
    descriptionEn: 'Complete media automation suite: Radarr, Sonarr, Prowlarr and qBittorrent ready on a shared network.',
    defaultPorts: [
      { key: 'RADARR_PORT', label: 'Radarr Web UI', defaultPort: 7878, proto: 'tcp' },
      { key: 'SONARR_PORT', label: 'Sonarr Web UI', defaultPort: 8989, proto: 'tcp' },
      { key: 'PROWLARR_PORT', label: 'Prowlarr Web UI', defaultPort: 9696, proto: 'tcp' },
      { key: 'QBIT_PORT', label: 'qBittorrent Web UI', defaultPort: 8085, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
      { key: 'PUID', label: 'PUID', defaultValue: '1000' },
      { key: 'PGID', label: 'PGID', defaultValue: '1000' },
      { key: 'DATA_DIR', label: 'Media & Downloads root', defaultValue: '/srv/data' },
    ],
    composeYaml: `services:
  radarr:
    image: lscr.io/linuxserver/radarr:latest
    container_name: radarr
    environment:
      - PUID=\${PUID:-1000}
      - PGID=\${PGID:-1000}
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./radarr:/config
      - \${DATA_DIR:-/srv/data}:/data
    ports:
      - "\${RADARR_PORT:-7878}:7878"
    restart: unless-stopped

  sonarr:
    image: lscr.io/linuxserver/sonarr:latest
    container_name: sonarr
    environment:
      - PUID=\${PUID:-1000}
      - PGID=\${PGID:-1000}
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./sonarr:/config
      - \${DATA_DIR:-/srv/data}:/data
    ports:
      - "\${SONARR_PORT:-8989}:8989"
    restart: unless-stopped

  prowlarr:
    image: lscr.io/linuxserver/prowlarr:latest
    container_name: prowlarr
    environment:
      - PUID=\${PUID:-1000}
      - PGID=\${PGID:-1000}
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./prowlarr:/config
    ports:
      - "\${PROWLARR_PORT:-9696}:9696"
    restart: unless-stopped

  qbittorrent:
    image: lscr.io/linuxserver/qbittorrent:latest
    container_name: qbittorrent
    environment:
      - PUID=\${PUID:-1000}
      - PGID=\${PGID:-1000}
      - TZ=\${TZ:-Europe/Madrid}
      - WEBUI_PORT=8080
    volumes:
      - ./qbittorrent:/config
      - \${DATA_DIR:-/srv/data}/torrents:/data/torrents
    ports:
      - "\${QBIT_PORT:-8085}:8080"
    restart: unless-stopped
`,
  },
  {
    id: 'adguard-home',
    name: 'AdGuard Home',
    category: 'network',
    icon: 'adguard-home',
    descriptionEs: 'Servidor DNS bloqueador de anuncios y rastreadores para toda tu red doméstica.',
    descriptionEn: 'Network-wide ad & tracker blocking DNS server for your entire home network.',
    defaultPorts: [
      { key: 'ADGUARD_DNS_PORT', label: 'DNS (UDP)', defaultPort: 53, proto: 'udp' },
      { key: 'ADGUARD_WEB_PORT', label: 'Admin Web UI', defaultPort: 3000, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
    ],
    composeYaml: `services:
  adguardhome:
    image: adguard/adguardhome:latest
    container_name: adguardhome
    environment:
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./work:/opt/adguardhome/work
      - ./conf:/opt/adguardhome/conf
    ports:
      - "\${ADGUARD_DNS_PORT:-53}:53/tcp"
      - "\${ADGUARD_DNS_PORT:-53}:53/udp"
      - "\${ADGUARD_WEB_PORT:-3000}:3000/tcp"
    restart: unless-stopped
`,
  },
  {
    id: 'vaultwarden',
    name: 'Vaultwarden',
    category: 'security',
    icon: 'vaultwarden',
    descriptionEs: 'Gestor de contraseñas ligero y autoalojado compatible con clientes Bitwarden.',
    descriptionEn: 'Lightweight self-hosted password manager compatible with official Bitwarden clients.',
    defaultPorts: [
      { key: 'VAULTWARDEN_PORT', label: 'Web Vault', defaultPort: 8222, proto: 'tcp' },
    ],
    envVars: [
      { key: 'DOMAIN', label: 'Public HTTPS URL', defaultValue: 'https://vault.example.com' },
      { key: 'ADMIN_TOKEN', label: 'Admin token', secret: true, generateHexBytes: 32 },
      { key: 'SIGNUPS_ALLOWED', label: 'Allow signups', defaultValue: 'false' },
    ],
    composeYaml: `services:
  vaultwarden:
    image: vaultwarden/server:latest
    container_name: vaultwarden
    environment:
      - DOMAIN=\${DOMAIN:-https://vault.example.com}
      - ADMIN_TOKEN=\${ADMIN_TOKEN}
      - SIGNUPS_ALLOWED=\${SIGNUPS_ALLOWED:-false}
    volumes:
      - ./data:/data
    ports:
      - "\${VAULTWARDEN_PORT:-8222}:80"
    restart: unless-stopped
`,
  },
  {
    id: 'ntfy',
    name: 'ntfy',
    category: 'home',
    icon: 'ntfy',
    descriptionEs: 'Servidor privado de notificaciones push vía HTTP para Vigiarr, scripts y automatizaciones.',
    descriptionEn: 'Self-hosted HTTP push notification server for Vigiarr, scripts and automations.',
    defaultPorts: [
      { key: 'NTFY_PORT', label: 'HTTP Port', defaultPort: 2586, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
      { key: 'NTFY_BASE_URL', label: 'Base URL', defaultValue: 'http://localhost:2586' },
    ],
    composeYaml: `services:
  ntfy:
    image: binwiederhier/ntfy:latest
    container_name: ntfy
    command:
      - serve
    environment:
      - TZ=\${TZ:-Europe/Madrid}
      - NTFY_BASE_URL=\${NTFY_BASE_URL:-http://localhost:2586}
      - NTFY_CACHE_FILE=/var/cache/ntfy/cache.db
    volumes:
      - ./cache:/var/cache/ntfy
      - ./etc:/etc/ntfy
    ports:
      - "\${NTFY_PORT:-2586}:80"
    restart: unless-stopped
`,
  },
  {
    id: 'stirling-pdf',
    name: 'Stirling-PDF',
    category: 'home',
    icon: 'stirling-pdf',
    descriptionEs: 'Navaja suiza web para unir, dividir, comprimir, firmar y hacer OCR de archivos PDF localmente.',
    descriptionEn: 'Web-based Swiss Army knife to merge, split, compress, sign and OCR PDF files locally.',
    defaultPorts: [
      { key: 'STIRLING_PORT', label: 'Web UI', defaultPort: 8082, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
      { key: 'DOCKER_ENABLE_SECURITY', label: 'Enable login security', defaultValue: 'false' },
    ],
    composeYaml: `services:
  stirling-pdf:
    image: frooodle/s-pdf:latest
    container_name: stirling-pdf
    environment:
      - TZ=\${TZ:-Europe/Madrid}
      - DOCKER_ENABLE_SECURITY=\${DOCKER_ENABLE_SECURITY:-false}
    volumes:
      - ./trainingData:/usr/share/tessdata
      - ./extraConfigs:/configs
      - ./customFiles:/customFiles
    ports:
      - "\${STIRLING_PORT:-8082}:8080"
    restart: unless-stopped
`,
  },
  {
    id: 'ollama',
    name: 'Ollama',
    category: 'ai',
    icon: 'ollama',
    descriptionEs: 'Ejecuta modelos de lenguaje (Llama, Qwen, Mistral, Gemma) localmente en tu servidor.',
    descriptionEn: 'Run open-weight LLMs (Llama, Qwen, Mistral, Gemma) locally on your server.',
    defaultPorts: [
      { key: 'OLLAMA_PORT', label: 'Ollama API', defaultPort: 11434, proto: 'tcp' },
    ],
    envVars: [
      { key: 'OLLAMA_KEEP_ALIVE', label: 'Keep model loaded', defaultValue: '5m' },
    ],
    composeYaml: `services:
  ollama:
    image: ollama/ollama:latest
    container_name: ollama
    environment:
      - OLLAMA_KEEP_ALIVE=\${OLLAMA_KEEP_ALIVE:-5m}
    volumes:
      - ./ollama:/root/.ollama
    ports:
      - "\${OLLAMA_PORT:-11434}:11434"
    restart: unless-stopped
`,
  },
  {
    id: 'wireguard-easy',
    name: 'WireGuard Easy (wg-easy)',
    category: 'network',
    icon: 'wireguard',
    descriptionEs: 'Servidor VPN WireGuard rápido y seguro con panel web y códigos QR para móviles.',
    descriptionEn: 'Fast and secure WireGuard VPN server with web dashboard and mobile QR codes.',
    defaultPorts: [
      { key: 'WG_PORT', label: 'WireGuard VPN (UDP)', defaultPort: 51820, proto: 'udp' },
      { key: 'WG_UI_PORT', label: 'Admin Web UI', defaultPort: 51821, proto: 'tcp' },
    ],
    envVars: [
      { key: 'WG_HOST', label: 'Public domain or IP', defaultValue: 'vpn.example.com' },
      { key: 'PASSWORD_HASH', label: 'Admin password / secret', secret: true, generateHexBytes: 24 },
    ],
    composeYaml: `services:
  wg-easy:
    image: ghcr.io/wg-easy/wg-easy:latest
    container_name: wg-easy
    environment:
      - WG_HOST=\${WG_HOST:-vpn.example.com}
      - PASSWORD_HASH=\${PASSWORD_HASH}
      - WG_PORT=\${WG_PORT:-51820}
    volumes:
      - ./etc_wireguard:/etc/wireguard
    ports:
      - "\${WG_PORT:-51820}:51820/udp"
      - "\${WG_UI_PORT:-51821}:51821/tcp"
    cap_add:
      - NET_ADMIN
      - SYS_MODULE
    sysctls:
      - net.ipv4.ip_forward=1
      - net.ipv4.conf.all.src_valid_mark=1
    restart: unless-stopped
`,
  },
  {
    id: 'mosquitto-zigbee2mqtt',
    name: 'Mosquitto + Zigbee2MQTT',
    category: 'home',
    icon: 'zigbee2mqtt',
    descriptionEs: 'Broker MQTT Mosquitto junto con Zigbee2MQTT para controlar sensores y luces Zigbee en Home Assistant.',
    descriptionEn: 'Mosquitto MQTT broker paired with Zigbee2MQTT to bridge Zigbee sensors and lights into Home Assistant.',
    defaultPorts: [
      { key: 'MQTT_PORT', label: 'MQTT Broker', defaultPort: 1883, proto: 'tcp' },
      { key: 'Z2M_PORT', label: 'Zigbee2MQTT Web UI', defaultPort: 8081, proto: 'tcp' },
    ],
    envVars: [
      { key: 'TZ', label: 'Timezone', defaultValue: 'Europe/Madrid' },
      { key: 'ZIGBEE_DEVICE', label: 'USB Coordinator path', defaultValue: '/dev/ttyUSB0' },
    ],
    composeYaml: `services:
  mosquitto:
    image: eclipse-mosquitto:2
    container_name: mosquitto
    volumes:
      - ./mosquitto/config:/mosquitto/config
      - ./mosquitto/data:/mosquitto/data
      - ./mosquitto/log:/mosquitto/log
    ports:
      - "\${MQTT_PORT:-1883}:1883"
    restart: unless-stopped

  zigbee2mqtt:
    image: koenkk/zigbee2mqtt:latest
    container_name: zigbee2mqtt
    depends_on:
      - mosquitto
    environment:
      - TZ=\${TZ:-Europe/Madrid}
    volumes:
      - ./zigbee2mqtt/data:/app/data
      - /run/udev:/run/udev:ro
    ports:
      - "\${Z2M_PORT:-8081}:8080"
    restart: unless-stopped
`,
  },
];

export function getStackTemplate(id: string): StackTemplate | undefined {
  return STACK_TEMPLATES.find((t) => t.id === id);
}

function sanitizeEnvValue(val: string): string {
  return val.replace(/[\r\n\0]/g, '');
}

/**
 * Renders a clean `.env` file for a stack template, applying user port/env overrides
 * and auto-generating cryptographic random hex secrets for `generateHexBytes` vars.
 */
export function renderTemplateEnv(
  tpl: StackTemplate,
  overrides: { ports?: Record<string, number>; env?: Record<string, string> } = {},
): { envContent: string; resolvedPorts: Array<{ key: string; port: number; proto: 'tcp' | 'udp' }> } {
  const lines: string[] = [`# Template: ${tpl.name} (${tpl.id})`];
  const resolvedPorts: Array<{ key: string; port: number; proto: 'tcp' | 'udp' }> = [];

  for (const p of tpl.defaultPorts) {
    const chosen = overrides.ports?.[p.key] ?? p.defaultPort;
    resolvedPorts.push({ key: p.key, port: chosen, proto: p.proto });
    lines.push(`${p.key}=${chosen}`);
  }

  for (const v of tpl.envVars) {
    const userVal = overrides.env?.[v.key];
    let finalVal: string;
    if (userVal !== undefined && userVal.trim() !== '') {
      finalVal = sanitizeEnvValue(userVal.trim());
    } else if (v.generateHexBytes && v.generateHexBytes > 0) {
      finalVal = randomBytes(v.generateHexBytes).toString('hex');
    } else {
      finalVal = sanitizeEnvValue(v.defaultValue ?? '');
    }
    lines.push(`${v.key}=${finalVal}`);
  }

  return { envContent: `${lines.join('\n')}\n`, resolvedPorts };
}
