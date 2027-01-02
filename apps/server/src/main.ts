import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp, type AppDeps } from './app.js';
import { startSampler } from './server/glances/sampler.js';
import { startDockerWatcher } from './server/docker/watcher.js';
import { getDockerService } from './server/docker/service.js';
import { sampleContainers, scanLogs } from './server/docker/health.js';
import { checkUpdates } from './server/docker/updates.js';
import { createMaintenance } from './server/maintenance/scheduler.js';
import { reconcileActivityRuns, sweepStaleActivity } from './server/activity/store.js';
import { loadConfig, type Config } from './config.js';
import { openDb } from './db/index.js';
import { bridgeGateways } from './net/home.js';
import { createHaClient } from './casa/ha-client.js';
import { createGo2RtcManager } from './casa/go2rtc.js';
import { listOnvifCamerasWithSecrets } from './casa/onvif-store.js';
import { getConnection } from './connections/store.js';
import { reconcileOrphans } from './server/docker/leftovers.js';
import { startDockerHousekeepingScheduler, sweepTasks } from './server/docker/sweeps.js';
import { tickUptimeMonitors } from './server/uptime/monitor.js';
import { tickScheduledBackups } from './server/backups/scheduler.js';
import { tickDailySummary } from './notifications/daily-summary.js';
const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

let config: Config;
try {
  config = loadConfig(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (config.publicUrl && config.trustedProxies.length === 0) {
  console.warn('AVISO: VIGIARR_PUBLIC_URL está definida pero VIGIARR_TRUSTED_PROXIES no. Lo que llegue por el túnel se tratará como "fuera de casa" y la cookie no llevará Secure. Pon la IP del contenedor de cloudflared en VIGIARR_TRUSTED_PROXIES.');
}
config.notHome = [...(config.notHome ?? []), ...(process.env.VIGIARR_DETECT_BRIDGE === '0' ? [] : bridgeGateways())];
if (config.adminTotp === false) console.warn('AVISO: VIGIARR_ADMIN_TOTP=false — el administrador entra sin doble factor. Úsalo solo para pruebas.');
mkdirSync(config.dataDir, { recursive: true });
const db = openDb(join(config.dataDir, 'vigiarr.sqlite'));
const webRoot = process.env.VIGIARR_WEB_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
const go2rtc = createGo2RtcManager({
  dataDir: config.dataDir,
  externalUrl: process.env.VIGIARR_GO2RTC_URL,
});
go2rtc.start();
void go2rtc.syncAll(listOnvifCamerasWithSecrets(db, config.secretKey)).catch(() => undefined);
const deps: AppDeps = { version, config, db, go2rtc, webRoot: existsSync(webRoot) ? webRoot : undefined };
if (process.env.VIGIARR_FAKE_DOCKER === '1') {
  if (process.env.NODE_ENV === 'production') {
    console.error('VIGIARR_FAKE_DOCKER no se puede usar en producción.');
    process.exit(1);
  }
  const { demoDocker, demoGlancesFetch, demoHost, seedDemo, demoIconsFetch, demoHa } = await import('./server/demo.js');
  seedDemo(db, Date.now());
  const host = demoHost();
  deps.demo = true;
  deps.docker = demoDocker();
  deps.glancesFetch = demoGlancesFetch;
  deps.iconFetch = demoIconsFetch;
  config.hostProc = host.proc;
  config.hostSys = host.sys;
  // Simulated Home Assistant built from a real snapshot: the demo never connects to a real one.
  deps.ha = demoHa().ha;
  (await import('./casa/demo-settings.js')).applyDemoCasaSettings(db);
  console.warn('AVISO: modo de demostración — Docker, Glances, RAID y Home Assistant simulados.');
} else {
  deps.ha = createHaClient({ getConn: () => getConnection(db, config.secretKey, 'homeassistant') });
  deps.ha.start();
}
const app = await buildApp(deps);
// Runs left in progress because the process died midway (e.g. while updating itself).
await reconcileActivityRuns({ ...deps, docker: deps.docker! }).catch((e) => console.error('Actividad:', (e as Error).message));
const stopSampler = startSampler(deps.monitor!, { hasWatchers: () => deps.hub!.hasSubscribers('glances.now') });
if (existsSync('/.dockerenv') && !deps.docker!.selfId()) console.warn('AVISO: no se ha podido identificar el contenedor de Vigiarr; la protección contra pararse a sí mismo depende de la etiqueta vigiarr.self de la imagen.');
const watcher = startDockerWatcher(deps);
let housekeepingTimer: ReturnType<typeof setInterval> | undefined;
const bootTimers: ReturnType<typeof setTimeout>[] = [];
const periodicIntervals: ReturnType<typeof setInterval>[] = [];
const addTimeout = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  bootTimers.push(t);
  return t;
};
const addInterval = (fn: () => void, ms: number) => {
  const i = setInterval(fn, ms);
  i.unref?.();
  periodicIntervals.push(i);
  return i;
};

// Leftovers from an unexpected shutdown: forgotten tasks and "-vigiarr-old" containers with no operation in progress (the demo leaves them in place so they can be seen).
// The helper of a recent self-update is left alone: it is still watching the new panel.
if (process.env.VIGIARR_FAKE_DOCKER !== '1') {
  const dockerDeps = { ...deps, docker: deps.docker! };
  void sweepTasks(dockerDeps, 'boot')
    .then(() => reconcileOrphans(dockerDeps))
    .catch((e) => console.error('Restos de Docker:', (e as Error).message));
  housekeepingTimer = startDockerHousekeepingScheduler(dockerDeps);
}
addTimeout(() => void watcher.checkAfterBoot(), 3 * 60_000);
const runUpdates = () => void checkUpdates({ ...deps, docker: deps.docker! }, Date.now()).catch((e) => console.error('Actualizaciones:', e.message));
if (process.env.VIGIARR_FAKE_DOCKER !== '1') {
  addTimeout(runUpdates, 60_000);
  addInterval(runUpdates, 30 * 60_000);
}
const maintenance = createMaintenance(deps);
const safe = (name: string, fn: () => Promise<unknown>) => () => void fn().catch((e) => console.error(`${name}:`, (e as Error).message));
addInterval(safe('Programación de discos', maintenance.tickSchedule), 5 * 60_000);
// Panel actions that stayed "in progress" and never finished.
addInterval(safe('Barrido de actividad', async () => sweepStaleActivity(deps)), 60_000);
// Container health: CPU/RAM every 5 min (7-day history) and log review every 10 min.
const dockerService = getDockerService(deps, deps.docker!);
const sampleNow = async () => {
  const r = await dockerService.list({ lanHost: '', awaitStats: true });
  if (r.available) sampleContainers(deps.db, r.containers, Date.now());
};
const scanNow = async () => {
  deps.containerLogs = await scanLogs(deps.docker!, config.hostRoot);
};
addTimeout(safe('Muestreo de contenedores', sampleNow), 30_000);
addInterval(safe('Muestreo de contenedores', sampleNow), 5 * 60_000);
addTimeout(safe('Revisión de logs', scanNow), 90_000);
addInterval(safe('Revisión de logs', scanNow), 10 * 60_000);
addInterval(safe('Revisión de tests de disco', maintenance.poll), 60 * 60_000);
maintenance.loadCachedSmart(); // show the last known disk data right away; the fresh read follows
addTimeout(safe('Lectura SMART', maintenance.refreshSmart), 30_000);
addInterval(safe('Lectura SMART', maintenance.refreshSmart), 6 * 60 * 60_000);
// External services uptime & SSL monitor (every 30s) + Daily Summary digest (every 60s)
addTimeout(safe('Monitor de servicios externos', async () => {
  const n = await tickUptimeMonitors(deps.db);
  if (n > 0) deps.alertsRealtime?.trigger(true);
}), 15_000);
addInterval(safe('Monitor de servicios externos', async () => {
  const n = await tickUptimeMonitors(deps.db);
  if (n > 0) deps.alertsRealtime?.trigger(true);
}), 30_000);
addInterval(safe('Resumen diario', async () => tickDailySummary(deps)), 30_000);
// Scheduled encrypted backups (Vigiarr Vault): check due targets every 5 min
addTimeout(safe('Copias de seguridad programadas', async () => tickScheduledBackups(deps)), 2 * 60_000);
addInterval(safe('Copias de seguridad programadas', async () => tickScheduledBackups(deps)), 5 * 60_000);
await app.listen({ host: '0.0.0.0', port: config.port });
console.log(`Vigiarr ${version} escuchando en :${config.port}`);

// Pre-warm hot in-memory caches in the background right after startup so the very first page load is fast.
if (process.env.VIGIARR_FAKE_DOCKER !== '1') {
  addTimeout(() => void deps.monitor?.tick().catch(() => undefined), 300);
  addTimeout(() => void dockerService.list({ lanHost: '', awaitStats: true }).catch(() => undefined), 1_000);
  addTimeout(() => void deps.mediaService?.getOverview().catch(() => undefined), 2_000);
}

let shuttingDown = false;
const shutdown = (sig: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Recibida señal ${sig}, cerrando Vigiarr…`);
  for (const t of bootTimers) clearTimeout(t);
  for (const i of periodicIntervals) clearInterval(i);
  if (housekeepingTimer) clearInterval(housekeepingTimer);
  try { stopSampler(); } catch { /* ignore */ }
  try { watcher.stop(); } catch { /* ignore */ }
  void (async () => {
    try { await app.close(); } catch { /* ignore */ }
    try { go2rtc.stop(); } catch { /* ignore */ }
    try { deps.ha?.stop?.(); } catch { /* ignore */ }
    try { db.$client.close(); } catch { /* ignore */ }
    process.exit(0);
  })();
};
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
