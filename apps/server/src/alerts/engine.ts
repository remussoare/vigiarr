import type { AlertItem, AlertsSummary, AlertLevel, PriorityLevel } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { casaState } from '../casa/service.js';
import { getDockerService } from '../server/docker/service.js';
import { listOnvifCameras } from '../casa/onvif-store.js';
import { isCameraAlertMuted } from '../botones/menu.js';
import { getNotificationSettings } from '../notifications/store.js';
import { evaluateRules, type RulesContext } from '../rules/evaluator.js';
import { listUptimeMonitorStates } from '../server/uptime/monitor.js';
import { listBackupTargetStates } from '../server/backups/store.js';
import { isCrashed } from '../server/docker/manual-stops.js';
import { mediaAlerts, withPriority } from './media-alerts.js';
import { getConnection } from '../connections/store.js';
import { fetchProwlarrIndexerIssues, type ProwlarrIndexerIssue } from '../media/adapters/prowlarr.js';
import { t } from '../i18n/index.js';

const MEDIA_TTL_MS = 60_000;
// First time each alert was seen (its time is that, not that of each evaluation).
const firstSeen = new WeakMap<AppDeps, Map<string, number>>();
// Media summary per instance: each query asks Radarr, Sonarr, Seerr, Jellyfin… for 11 things
const mediaCache = new WeakMap<AppDeps, { at: number; data: unknown }>();
const prowlarrCache = new WeakMap<AppDeps, { at: number; issues: ProwlarrIndexerIssue[] }>();

/** Media summary cached for a minute (alerts are evaluated every few seconds). */
export async function cachedMediaOverview(deps: AppDeps, now: number): Promise<any> {
  if (!deps.mediaService) return null;
  const hit = mediaCache.get(deps);
  if (hit && now - hit.at < MEDIA_TTL_MS) return hit.data;
  const data = await deps.mediaService.getOverview().catch(() => null);
  mediaCache.set(deps, { at: now, data });
  return data;
}

const LEVEL_RANK: Record<AlertLevel, number> = {
  critico: 0,
  grave: 1,
  aviso: 2,
  info: 3,
};

// In-memory cache for docker.df() to avoid overloading the daemon
let cachedDockerDf: { data: any; expiresAt: number } | null = null;

/**
 * Evaluates the platform's full state (Home, Server, Docker and Media)
 * and generates the unified list of alerts classified by severity.
 */
export async function evaluateAlerts(deps: AppDeps, dismissed: Set<string> = new Set()): Promise<AlertsSummary> {
  const clock = deps.clock ?? Date.now;
  const now = clock();
  const alerts: AlertItem[] = [];
  const notifSettings = getNotificationSettings(deps.db, deps.config.secretKey);

  // ========================================================
  // 1. HOME (Home Assistant + direct MQTT / Zigbee2MQTT)
  // ========================================================
  if (deps.ha || deps.mqtt?.hasDevices()) {
    try {
      const haStatus = deps.ha ? deps.ha.status() : 'unset';
      const snap = deps.ha ? deps.ha.snapshot() : null;
      // "Connecting" (startup or reconnection) is not an outage.
      const isDown = haStatus === 'down';

      if (isDown) {
        alerts.push({
          id: 'casa:ha:down',
          level: 'grave',
          source: 'casa',
          title: t('alerts.ha.down.title'),
          detail: t('alerts.ha.down.detail'),
          timestamp: now,
          icon: 'cloud_off',
          href: '/ajustes/conexiones',
          actionLabel: t('alerts.action.connections'),
          quickAction: {
            label: t('alerts.ha.down.reconnect'),
            icon: 'sync',
            endpoint: '/admin/connections/homeassistant/reconnect',
            method: 'POST',
          },
        });
      }

      const casa = casaState(deps);
      const zoneMap = new Map<string, string>();
      for (const floor of casa.floors) {
        for (const zone of floor.zones) {
          zoneMap.set(zone.id, zone.name);
        }
      }

      // Home Assistant alarm panel (alarm triggered / intrusion)
      for (const st of Object.values(snap?.states ?? {})) {
        if (st.entity_id.startsWith('alarm_control_panel.') && st.state === 'triggered') {
          alerts.push({
            id: `casa:alarm:triggered:${st.entity_id}`,
            level: 'critico',
            source: 'casa',
            title: t('alerts.alarm.title', { name: st.attributes?.friendly_name || st.entity_id }),
            detail: t('alerts.alarm.detail'),
            timestamp: now,
            icon: 'notifications_active',
            href: '/casa/seguridad',
            actionLabel: t('alerts.action.security'),
          });
        }
      }

      for (const dev of Object.values(casa.devices)) {
        const zoneName = dev.zone ? zoneMap.get(dev.zone) ?? dev.zone : '';
        const where = zoneName || t('alerts.home');
        const dc = dev.attrs.deviceClass ?? '';

        // Water leak / flood
        if (dc === 'moisture' && dev.state === 'on') {
          alerts.push({
            id: `casa:moisture:${dev.id}`,
            level: 'critico',
            source: 'casa',
            title: t('alerts.moisture.title', { name: dev.name }),
            detail: t('alerts.moisture.detail', { zone: where }),
            timestamp: now,
            icon: 'water_damage',
            href: '/casa/seguridad',
            actionLabel: t('alerts.action.security'),
            entityId: dev.id,
          });
        }

        // Smoke or fire
        if (dc === 'smoke' && dev.state === 'on') {
          alerts.push({
            id: `casa:smoke:${dev.id}`,
            level: 'critico',
            source: 'casa',
            title: t('alerts.smoke.title', { name: dev.name }),
            detail: t('alerts.smoke.detail', { zone: where }),
            timestamp: now,
            icon: 'detector_smoke',
            href: '/casa/seguridad',
            actionLabel: t('alerts.action.security'),
            entityId: dev.id,
          });
        }

        // Gas or carbon monoxide
        if ((dc === 'gas' || dc === 'carbon_monoxide') && dev.state === 'on') {
          alerts.push({
            id: `casa:gas:${dev.id}`,
            level: 'critico',
            source: 'casa',
            title: t('alerts.gas.title', { name: dev.name }),
            detail: t('alerts.gas.detail', { zone: where }),
            timestamp: now,
            icon: 'gas_meter',
            href: '/casa/seguridad',
            actionLabel: t('alerts.action.security'),
            entityId: dev.id,
          });
        }

        // Tamper or sensor failure
        if ((dc === 'tamper' || dc === 'problem') && dev.state === 'on') {
          alerts.push({
            id: `casa:tamper:${dev.id}`,
            level: 'grave',
            source: 'casa',
            title: t('alerts.tamper.title', { name: dev.name }),
            detail: t('alerts.tamper.detail', { zone: where }),
            timestamp: now,
            icon: 'security',
            href: '/casa/seguridad',
            entityId: dev.id,
          });
        }

        // Low battery in wireless sensors (< batteryWarningPercent)
        const batteryCritical = notifSettings.thresholds?.batteryCriticalPercent ?? 5;
        const batteryWarning = notifSettings.thresholds?.batteryWarningPercent ?? 15;
        if (dev.attrs.battery != null && dev.attrs.battery <= batteryWarning) {
          const isCritical = dev.attrs.battery <= batteryCritical;
          alerts.push({
            id: `casa:battery:${dev.id}`,
            subject: dev.name,
            level: isCritical ? 'critico' : 'aviso',
            source: 'casa',
            title: t(isCritical ? 'alerts.battery.title.critical' : 'alerts.battery.title.low', { name: dev.name, pct: dev.attrs.battery }),
            detail: t('alerts.battery.detail', { zone: where, pct: dev.attrs.battery, threshold: batteryWarning }),
            timestamp: now,
            icon: 'battery_alert',
            href: '/ajustes/casa',
            actionLabel: t('alerts.action.devices'),
            entityId: dev.id,
          });
        }


        // Disconnected or unavailable device
        if (!dev.available && dev.state === 'unavailable') {
          alerts.push({
            id: `casa:unavailable:${dev.id}`,
            subject: dev.name,
            level: 'aviso',
            source: 'casa',
            title: t('alerts.unavailable.title', { name: dev.name }),
            detail: t('alerts.unavailable.detail', { zone: where }),
            timestamp: now,
            icon: 'signal_cellular_connected_no_internet_0_bar',
            href: '/ajustes/casa',
            entityId: dev.id,
          });
        }
      }
    } catch (e) {
      console.error('Avisos Casa:', (e as Error).message);
    }
  }

  // 1b. NATIVE ONVIF CAMERAS (Motion & smart detection)
  if (deps.onvifMotion) {
    try {
      const KIND_META = {
        person: { icon: 'person', level: 'aviso' as const, title: 'alerts.camera.person.title' as const, detail: 'alerts.camera.person.detail' as const },
        vehicle: { icon: 'directions_car', level: 'aviso' as const, title: 'alerts.camera.vehicle.title' as const, detail: 'alerts.camera.vehicle.detail' as const },
        line: { icon: 'border_horizontal', level: 'aviso' as const, title: 'alerts.camera.line.title' as const, detail: 'alerts.camera.line.detail' as const },
        intrusion: { icon: 'gpp_maybe', level: 'grave' as const, title: 'alerts.camera.intrusion.title' as const, detail: 'alerts.camera.intrusion.detail' as const },
        tamper: { icon: 'videocam_off', level: 'grave' as const, title: 'alerts.camera.tamper.title' as const, detail: 'alerts.camera.tamper.detail' as const },
        motion: { icon: 'directions_run', level: 'aviso' as const, title: 'alerts.camera.motion.title' as const, detail: 'alerts.camera.motion.detail' as const },
      };
      for (const cam of listOnvifCameras(deps.db)) {
        if (!cam.enabled || !cam.motionAlerts) continue;
        if (isCameraAlertMuted(cam.id, now)) continue;
        if (deps.onvifMotion.isMotionActive(cam.id)) {
          const kind = deps.onvifMotion.motionKind(cam.id) ?? 'motion';
          const meta = KIND_META[kind];
          alerts.push({
            id: `casa:onvif:motion:${cam.id}`,
            subject: cam.name,
            level: meta.level,
            source: 'casa',
            title: t(meta.title, { name: cam.name }),
            detail: t(meta.detail, { name: cam.name }),
            timestamp: deps.onvifMotion.lastMotionAt(cam.id) ?? now,
            icon: meta.icon,
            href: '/casa/seguridad',
            actionLabel: t('alerts.action.security'),
            entityId: cam.id,
          });
        }
      }
    } catch (e) {
      console.error('Avisos ONVIF:', (e as Error).message);
    }
  }

  // ========================================================
  // 2. SERVER AND STORAGE (Hardware, RAID, Disks, FS)
  // ========================================================
  let srvFs: Array<{ mount: string; percent: number }> = [];
  if (deps.monitor) {
    try {
      const srv = deps.monitor.latest() ?? (await deps.monitor.tick().catch(() => undefined));
      if (srv) {
        // RAID
        srvFs = srv.glances?.available ? (srv.glances.snapshot.fs ?? []) : [];
        for (const r of srv.raid ?? []) {
          if (r.state === 'degradado') {
            alerts.push({
              id: `servidor:raid:degradado:${r.device}`,
              level: 'critico',
              source: 'servidor',
              title: t('alerts.raid.title', { device: r.device }),
              detail: t('alerts.raid.detail', { pattern: r.pattern }),
              timestamp: now,
              icon: 'sync_problem',
              href: '/servidor/discos',
              actionLabel: t('alerts.action.raid'),
            });
          }
        }

        // Disks and SMART
        for (const d of srv.disks ?? []) {
          if (d.level === 'fallo') {
            alerts.push({
              id: `servidor:smart:${d.device}`,
              level: 'critico',
              source: 'servidor',
              title: t('alerts.smart.fail.title', { device: d.device }),
              detail: t('alerts.smart.fail.detail'),
              timestamp: now,
              icon: 'disc_full',
              href: '/servidor/discos',
              actionLabel: t('alerts.action.disks'),
            });
          } else if (d.level === 'vigilar') {
            alerts.push({
              id: `servidor:smart:${d.device}`,
              level: 'aviso',
              source: 'servidor',
              title: t('alerts.smart.watch.title', { device: d.device }),
              detail: t('alerts.smart.watch.detail', { reallocated: d.reallocated ?? 0, pending: d.pending ?? 0 }),
              timestamp: now,
              icon: 'warning',
              href: '/servidor/discos',
              actionLabel: t('alerts.action.disks'),
              quickAction: {
                label: t('alerts.smart.watch.test'),
                icon: 'speed',
                endpoint: `/admin/disks/${encodeURIComponent(d.device)}/smart-test`,
                method: 'POST',
                body: { type: 'short' },
              },
            });
          }

          if (d.tempC && d.tempC > 55) {
            alerts.push({
              id: `servidor:disk:temp:${d.device}`,
              level: 'aviso',
              source: 'servidor',
              title: t('alerts.disk.temp.title', { device: d.device, temp: d.tempC }),
              detail: t('alerts.disk.temp.detail'),
              timestamp: now,
              icon: 'device_thermostat',
              href: '/servidor/discos',
            });
          }
        }

        // Storage (mount points) and Glances performance
        if (srv.glances?.available) {
          const snap = srv.glances.snapshot;
          const diskCritical = notifSettings.thresholds?.diskCriticalPercent ?? 95;
          const diskWarning = notifSettings.thresholds?.diskWarningPercent ?? 85;

          for (const fs of snap.fs ?? []) {
            if (fs.percent >= diskCritical) {
              alerts.push({
                id: `servidor:fs:${fs.mount}`,
                level: 'critico',
                source: 'servidor',
                title: t('alerts.fs.critical.title', { mount: fs.mount, pct: fs.percent }),
                detail: t('alerts.fs.critical.detail', { free: 100 - diskCritical, mount: fs.mount }),
                timestamp: now,
                icon: 'storage',
                href: '/servidor',
                actionLabel: t('alerts.action.space'),
              });
            } else if (fs.percent >= diskWarning) {
              alerts.push({
                id: `servidor:fs:${fs.mount}`,
                level: 'grave',
                source: 'servidor',
                title: t('alerts.fs.low.title', { mount: fs.mount, pct: fs.percent }),
                detail: t('alerts.fs.low.detail', { threshold: diskWarning }),
                timestamp: now,
                icon: 'storage',
                href: '/servidor',
              });
            }
          }

          // RAM
          const ramCritical = notifSettings.thresholds?.ramCriticalPercent ?? 95;
          if (snap.mem?.percent && snap.mem.percent >= ramCritical) {
            alerts.push({
              id: 'servidor:mem:critico',
              level: 'grave',
              source: 'servidor',
              title: t('alerts.ram.title', { pct: Math.round(snap.mem.percent) }),
              detail: t('alerts.ram.detail', { threshold: ramCritical }),
              timestamp: now,
              icon: 'memory',
              href: '/servidor',
            });
          }

          // Sustained CPU
          const cpuWarning = notifSettings.thresholds?.cpuWarningPercent ?? 92;
          if (snap.cpu?.percent && snap.cpu.percent >= cpuWarning) {
            alerts.push({
              id: 'servidor:cpu:alto',
              level: 'aviso',
              source: 'servidor',
              title: t('alerts.cpu.title', { pct: Math.round(snap.cpu.percent) }),
              detail: t('alerts.cpu.detail', { threshold: cpuWarning }),
              timestamp: now,
              icon: 'speed',
              href: '/servidor',
            });
          }
        }

      }
    } catch (e) {
      console.error('Avisos Servidor:', (e as Error).message);
    }
  }

  // ========================================================
  // 3. DOCKER AND CONTAINERS
  // ========================================================
  let containers: RulesContext['containers'];
  if (deps.docker) {
    try {
      const docker = getDockerService(deps, deps.docker);
      // No CPU/RAM stats: alerts do not use them and requesting them every 5 s loads Docker heavily.
      const r = await docker.list({ lanHost: '', refreshStats: false }).catch(() => null);

      if (!r || !r.available) {
        alerts.push({
          id: 'docker:engine:down',
          level: 'critico',
          source: 'docker',
          title: t('alerts.docker.down.title'),
          detail: t('alerts.docker.down.detail'),
          timestamp: now,
          icon: 'error',
          href: '/docker/contenedores',
        });
      } else {
        containers = r.containers;
        for (const c of r.containers) {
          if (c.status === 'hidden') continue;

          const isVigiarr = c.isSelf || c.name === 'vigiarr';
          if (isCrashed(deps, c, now)) {
            alerts.push({
              id: `docker:container:exited:${c.name}`,
              level: isVigiarr ? 'critico' : 'grave',
              source: 'docker',
              title: t('alerts.container.exited.title', { name: c.name }),
              detail: t(c.lastExit?.oom ? 'alerts.container.exited.detailOom' : 'alerts.container.exited.detail', { code: c.lastExit?.code ?? '?' }),
              timestamp: now,
              icon: 'error',
              href: `/docker/contenedores/${encodeURIComponent(c.name)}`,
              actionLabel: t('alerts.action.container'),
              quickAction: {
                label: t('alerts.container.exited.start'),
                icon: 'play_arrow',
                endpoint: `/server/containers/${encodeURIComponent(c.name)}/start`,
                method: 'POST',
              },
            });
          } else if (c.state === 'restarting') {
            alerts.push({
              id: `docker:container:restart:${c.name}`,
              level: 'grave',
              source: 'docker',
              title: t('alerts.container.restart.title', { name: c.name }),
              detail: t('alerts.container.restart.detail', { count: c.restartCount }),
              timestamp: now,
              icon: 'restart_alt',
              href: `/docker/contenedores/${encodeURIComponent(c.name)}`,
              actionLabel: t('alerts.action.logs'),
              quickAction: {
                label: t('alerts.container.restart.action'),
                icon: 'restart_alt',
                endpoint: `/server/containers/${encodeURIComponent(c.name)}/restart`,
                method: 'POST',
              },
            });
          } else if (c.state === 'running' && c.health === 'unhealthy') {
            alerts.push({
              id: `docker:container:unhealthy:${c.name}`,
              level: 'grave',
              source: 'docker',
              title: t('alerts.container.unhealthy.title', { name: c.name }),
              detail: t('alerts.container.unhealthy.detail'),
              timestamp: now,
              icon: 'heart_broken',
              href: `/docker/contenedores/${encodeURIComponent(c.name)}`,
              quickAction: {
                label: t('alerts.container.restart.action'),
                icon: 'restart_alt',
                endpoint: `/server/containers/${encodeURIComponent(c.name)}/restart`,
                method: 'POST',
              },
            });
          }

          if (c.update === 'available') {
            alerts.push({
              id: `docker:container:update:${c.name}`,
              subject: c.name,
              level: 'info',
              source: 'docker',
              title: t('alerts.container.update.title', { name: c.name }),
              detail: t('alerts.container.update.detail'),
              timestamp: now,
              icon: 'upgrade',
              href: `/docker/contenedores/${encodeURIComponent(c.name)}`,
              // The quick action is already "Update": the link leads to the container.
              actionLabel: t('alerts.action.container'),
              quickAction: {
                label: t('alerts.container.update.action'),
                icon: 'upgrade',
                endpoint: isVigiarr ? '/admin/self-update/update' : `/admin/docker/containers/${encodeURIComponent(c.name)}/update`,
                method: 'POST',
                confirmTitle: t('alerts.container.update.confirm', { name: c.name }),
              },
            });
          }
        }

        // Detection of orphan / leftover volumes in Docker (60 s cache)
        try {
          let df: any = null;
          if (cachedDockerDf && now < cachedDockerDf.expiresAt) {
            df = cachedDockerDf.data;
          } else {
            df = await deps.docker.df().catch(() => null);
            if (df) {
              cachedDockerDf = { data: df, expiresAt: now + 60_000 };
            }
          }
          if (df && Array.isArray(df.Volumes)) {
            const dangling = df.Volumes.filter((v: any) => (v.UsageData?.RefCount ?? 0) === 0);
            const danglingBytes = dangling.reduce((acc: number, v: any) => acc + (v.UsageData?.Size ?? 0), 0);
            if (dangling.length > 2) {
              const mb = Math.round(danglingBytes / (1024 * 1024));
              alerts.push({
                id: 'docker:volumes:dangling',
                level: 'info',
                source: 'docker',
                title: t('alerts.volumes.title', { count: dangling.length }),
                detail: mb > 0 ? t('alerts.volumes.detailSize', { size: mb > 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB` }) : t('alerts.volumes.detail'),
                timestamp: now,
                icon: 'inventory_2',
                href: '/docker/espacio',
                actionLabel: t('alerts.action.space'),
                quickAction: {
                  label: t('alerts.volumes.clean'),
                  icon: 'delete_sweep',
                  endpoint: '/admin/docker/volumes/prune',
                  method: 'POST',
                  confirmTitle: t('alerts.volumes.confirm'),
                },
              });
            }
          }
        } catch {
          /* ignore docker df failure */
        }
      }
    } catch (e) {
      console.error('Avisos Docker:', (e as Error).message);
    }
  }

  // ========================================================
  // 4. MEDIA AND DOWNLOADS
  // ========================================================
  let sharedMediaOverview: any = null;
  if (deps.mediaService) {
    try {
      sharedMediaOverview = await cachedMediaOverview(deps, now);
      if (sharedMediaOverview) {
        // Orphan file detection by Cleanuparr
        const cleanup = sharedMediaOverview.cleanuparr as any;
        if (cleanup && typeof cleanup === 'object' && notifSettings.mediaAlerts.orphans.enabled) {
          if (typeof cleanup.orphanCount === 'number' && cleanup.orphanCount > 0) {
            alerts.push(withPriority({
              id: 'media:cleanuparr:orphans',
              level: 'aviso',
              source: 'media',
              title: t('alerts.orphans.title', { count: cleanup.orphanCount }),
              detail: cleanup.lastMessage || t('alerts.orphans.detail', { count: cleanup.orphanCount }),
              timestamp: now,
              icon: 'cleaning_services',
              href: '/multimedia',
              actionLabel: t('alerts.action.media'),
            }, notifSettings.mediaAlerts.orphans));
          } else if (Array.isArray(cleanup)) {
            for (const item of cleanup) {
              alerts.push({
                id: `media:cleanuparr:${item.id}`,
                level: 'aviso',
                source: 'media',
                title: item.title || t('alerts.cleanuparr.title'),
                detail: item.message,
                timestamp: now,
                icon: 'cleaning_services',
                href: '/multimedia',
                actionLabel: t('alerts.action.media'),
              });
            }
          }
        }
      }
      // What Cleanuparr reports and problem downloads from Radarr/Sonarr (no rules); event ones persist even if a reading fails.
      alerts.push(...mediaAlerts(deps, sharedMediaOverview, now, notifSettings.mediaAlerts));
    } catch (e) {
      console.error('Avisos Media:', (e as Error).message);
    }
  }

  // 4a. PROWLARR INDEXER HEALTH (60 s cache)
  try {
    const prowlarrConn = getConnection(deps.db, deps.config.secretKey, 'prowlarr');
    if (prowlarrConn && prowlarrConn.url?.trim()) {
      const hit = prowlarrCache.get(deps);
      let issues: ProwlarrIndexerIssue[];
      if (hit && now - hit.at < MEDIA_TTL_MS) {
        issues = hit.issues;
      } else {
        issues = await fetchProwlarrIndexerIssues(prowlarrConn, deps.iconFetch ?? fetch).catch(() => []);
        prowlarrCache.set(deps, { at: now, issues });
      }
      if (issues.length > 0) {
        const names = issues
          .map((i) => i.name)
          .slice(0, 5)
          .join(', ');
        alerts.push({
          id: 'media:prowlarr:indexers',
          level: 'aviso',
          source: 'media',
          title: t('alerts.prowlarr.title', { count: issues.length }),
          detail: t('alerts.prowlarr.detail', { names }),
          timestamp: now,
          icon: 'travel_explore',
          href: '/ajustes/conexiones',
          actionLabel: t('alerts.action.connections'),
        });
      }
    }
  } catch {
    /* ignore */
  }

  // ========================================================
  // 4b. EXTERNAL SERVICES UPTIME & SSL MONITORS
  // ========================================================
  try {
    const monitors = listUptimeMonitorStates(deps.db).filter((m) => m.enabled);
    for (const m of monitors) {
      if (m.lastStatus === 'down') {
        alerts.push({
          id: `uptime:down:${m.id}`,
          level: 'grave',
          source: 'servidor',
          icon: 'language',
          title: `${m.name} sin respuesta`,
          detail: `${m.url}${m.lastError ? ` · ${m.lastError}` : ''}`,
          href: '/servidor/monitores',
          timestamp: m.lastCheckedAt ?? now,
        });
      }
      if (m.sslDaysLeft != null && m.sslDaysLeft <= 14) {
        alerts.push({
          id: `uptime:ssl:${m.id}`,
          level: m.sslDaysLeft <= 3 ? 'grave' : 'aviso',
          source: 'servidor',
          icon: 'lock_clock',
          title: `Certificado SSL de ${m.name}`,
          detail: m.sslDaysLeft <= 0 ? `Caducado (${m.url})` : `Caduca en ${m.sslDaysLeft} días (${m.url})`,
          href: '/servidor/monitores',
          timestamp: m.lastCheckedAt ?? now,
        });
      }
    }
  } catch {
    /* ignore */
  }

  // 4c. VIGIARR VAULT SCHEDULED BACKUPS
  // ========================================================
  try {
    const backupList = listBackupTargetStates(deps.db).filter((b) => b.enabled);
    for (const b of backupList) {
      if (b.lastStatus === 'error') {
        alerts.push({
          id: `server:backup:failed:${b.id}`,
          level: 'grave',
          source: 'servidor',
          icon: 'backup',
          title: t('alerts.backup.failed.title', { name: b.name }),
          detail: b.lastError
            ? t('alerts.backup.failed.detailError', { error: b.lastError })
            : t('alerts.backup.failed.detail'),
          href: '/ajustes/servidor',
          actionLabel: t('alerts.action.backups'),
          timestamp: b.lastRunAt ?? now,
        });
      }
    }
  } catch {
    /* ignore */
  }

  // 5. USER / AI RULES AND AUTOMATIONS
  // ========================================================
  try {
    const ruleAlerts = await evaluateRules(deps, { overview: sharedMediaOverview, containers, fs: srvFs });
    alerts.push(...ruleAlerts);
  } catch (err) {
    console.error('Avisos Automatizaciones:', (err as Error).message);
  }

  // Apply exceptions and priority levels customized by the user
  const overrides = notifSettings.overrides ?? { containers: {}, devices: {}, disks: {} };
  for (const alert of alerts) {
    let override: PriorityLevel | undefined;
    if (alert.source === 'docker') {
      const match = alert.id.match(/^docker:container:[^:]+:([^:]+)$/);
      if (match) {
        override = overrides.containers?.[match[1]];
      }
    } else if (alert.source === 'casa' && alert.entityId) {
      override = overrides.devices?.[alert.entityId];
    } else if (alert.source === 'servidor') {
      const parts = alert.id.split(':');
      const target = parts[parts.length - 1];
      if (target) {
        override = overrides.disks?.[target];
      }
    }

    if (override) {
      alert.priorityOverride = override;
      if (override === 'vital') {
        alert.level = 'critico';
      }
    }
  }

  // Time of each alert: when it first appeared (forgotten as soon as it stops being there)
  const seen = firstSeen.get(deps) ?? new Map<string, number>();
  firstSeen.set(deps, seen);
  const ids = new Set(alerts.map((a) => a.id));
  for (const id of seen.keys()) if (!ids.has(id)) seen.delete(id);
  for (const a of alerts) {
    if (!seen.has(a.id)) seen.set(a.id, a.timestamp);
    a.timestamp = seen.get(a.id)!;
  }

  // Filter alerts dismissed by the user
  const activeAlerts = alerts.filter((a) => !dismissed.has(a.id));

  // Sort from most to least severe, and by date descending
  activeAlerts.sort((a, b) => {
    const diff = LEVEL_RANK[a.level] - LEVEL_RANK[b.level];
    if (diff !== 0) return diff;
    return b.timestamp - a.timestamp;
  });

  const criticos = activeAlerts.filter((a) => a.level === 'critico').length;
  const graves = activeAlerts.filter((a) => a.level === 'grave').length;
  const avisos = activeAlerts.filter((a) => a.level === 'aviso').length;
  const info = activeAlerts.filter((a) => a.level === 'info').length;

  return {
    total: activeAlerts.length,
    criticos,
    graves,
    avisos,
    info,
    alerts: activeAlerts,
  };
}
