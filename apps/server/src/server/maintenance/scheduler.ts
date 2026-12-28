import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { t } from '../../i18n/index.js';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import { recordEvent } from '../../events/store.js';
import { getSettings } from '../../settings/store.js';
import type { User } from '../../users/repo.js';
import { readRaid } from '../glances/raid.js';
import type { SmartReading } from '../glances/smart.js';
import type { DockerPort } from '../docker/port.js';
import { listDisks, raidCheckSpec, smartReadSpec, smartTestSpec, InvalidDeviceError, MD_RE } from '../docker/tools.js';
import { isSelfContainer } from '../docker/model.js';
import { finishRun, parseSmartctl, ranSince, runningRuns, startRun, type RunTask } from './runs.js';
import { publishActivity } from '../activity/store.js';

export interface MaintenanceSchedule {
  smartShort: 'off' | 'daily';
  smartLong: 'off' | 'weekly' | 'monthly';
  raidCheck: 'off' | 'monthly';
  hour: number;
  weekday: number;
}
export const DEFAULT_SCHEDULE: MaintenanceSchedule = { smartShort: 'daily', smartLong: 'weekly', raidCheck: 'off', hour: 3, weekday: 0 };
export class NoSuchDiskError extends Error {}
export class DiskBusyError extends Error {}
export class ToolsUnavailableError extends Error {}

/** Maximum time a test can stay "in progress" without giving a result. */
/** Margin for the disk to start the test or record its result before we stop waiting. */
const IDLE_NO_RESULT_MS = 30 * 60_000;
const MAX_RUNNING_MS: Record<RunTask, number> = { smart_short: 2 * 3600_000, smart_long: 48 * 3600_000, raid_check: 72 * 3600_000, smart_read: 3600_000 };

type Deps = AppDeps & { docker?: DockerPort };

export function createMaintenance(deps: Deps) {
  const clock = deps.clock ?? Date.now;
  const docker = deps.docker!;
  const hostSys = deps.config.hostSys ?? '/host/sys';
  const hostProc = deps.config.hostProc ?? '/host/proc';
  const schedule = (): MaintenanceSchedule => ({ ...DEFAULT_SCHEDULE, ...(getSettings(deps.db).maintenance ?? {}) });
  const busy = (target: string) => runningRuns(deps.db).some((r) => r.target === target);

  /** Image for the tasks: that of the Vigiarr container itself (ships smartmontools). */
  async function toolsImage(): Promise<string> {
    try {
      const self = (await docker.listContainers()).find((c) => isSelfContainer(c, docker.selfId()));
      if (self) return self.ImageID;
    } catch {
      /* Docker unavailable */
    }
    if (process.env.VIGIARR_TOOLS_IMAGE) return process.env.VIGIARR_TOOLS_IMAGE;
    throw new ToolsUnavailableError();
  }

  async function startSmartTest(device: string, type: 'short' | 'long', user?: User) {
    smartTestSpec('validar', device, type); // // validates the name first of all
    if (!listDisks(hostSys).includes(device)) throw new NoSuchDiskError(device);
    if (busy(device)) throw new DiskBusyError(device);
    const task: RunTask = type === 'short' ? 'smart_short' : 'smart_long';
    const by = user ? user.username : 'programado';
    const id = startRun(deps.db, task, device, clock(), { by });
    publishActivity(deps);
    try {
      const image = await toolsImage();
      const before = await readSmart(device, image);
      const r = await docker.runOneShot(smartTestSpec(image, device, type));
      const parsed = parseSmartctl(device, r.output, r.exitCode);
      if (!parsed || parsed.deviceError) finishRun(deps.db, id, 'not_started', clock(), { by, error: t('maintenance.error.testNotStarted'), detail: r.output.slice(0, 500) || t('maintenance.detail.exitCode', { code: r.exitCode }) });
      else if (before?.reading.powerOnHours != null) {
        // The usage hours are stored at the start so the result is not confused with that of a previous test.
        deps.db.$client.prepare('update maintenance_runs set details = ? where id = ?').run(JSON.stringify({ by, startHours: before.reading.powerOnHours }), id);
      }
    } catch (e) {
      finishRun(deps.db, id, 'not_started', clock(), { by, error: t('maintenance.error.testNotStarted'), detail: (e as Error).message });
    }
    if (user) logAudit(deps.db, { userId: user.id, action: 'disk.smart_test', target: `disk:${device}`, details: { type } }, clock);
    publishActivity(deps);
    return id;
  }

  async function startRaidCheck(md: string, user?: User) {
    raidCheckSpec('validar', md);
    const array = readRaid(hostProc, hostSys).find((r) => r.device === md);
    if (!array) throw new NoSuchDiskError(md);
    // If it is already checking, rebuilding or degraded, the kernel would answer EBUSY (or it is not advisable).
    if (busy(md) || array.state !== 'correcto') throw new DiskBusyError(md);
    const id = startRun(deps.db, 'raid_check', md, clock(), user ? { by: user.username } : { by: 'programado' });
    publishActivity(deps);
    try {
      const r = await docker.runOneShot(raidCheckSpec(await toolsImage(), md));
      if (r.exitCode !== 0) finishRun(deps.db, id, 'not_started', clock(), { by: user ? user.username : 'programado', error: t('maintenance.error.checkNotStarted'), detail: r.output.slice(0, 500) || t('maintenance.detail.exitCode', { code: r.exitCode }) });
    } catch (e) {
      finishRun(deps.db, id, 'not_started', clock(), { by: user ? user.username : 'programado', error: t('maintenance.error.checkNotStarted'), detail: (e as Error).message });
    }
    if (user) logAudit(deps.db, { userId: user.id, action: 'disk.raid_check', target: `raid:${md}` }, clock);
    publishActivity(deps);
    return id;
  }

  async function readSmart(device: string, image?: string): Promise<ReturnType<typeof parseSmartctl>> {
    try {
      const r = await docker.runOneShot(smartReadSpec(image ?? (await toolsImage()), device));
      const p = parseSmartctl(device, r.output, r.exitCode);
      return p && !p.deviceError ? p : null; // // asleep or no access: there is no reading
    } catch {
      return null;
    }
  }

  /** Reviews the tasks in progress (every hour). */
  async function poll() {
    const raid = readRaid(hostProc, hostSys);
    let changed = false;
    for (const run of runningRuns(deps.db)) {
      // The limit comes first: a hung SMART read cannot stay "in progress" forever either.
      if (clock() - run.startedAt > (MAX_RUNNING_MS[run.task as RunTask] ?? 3600_000)) {
        finishRun(deps.db, run.id, 'unknown', clock(), { ...(run.details as object), note: t('maintenance.note.noResultInTime') });
        changed = true;
        continue;
      }
      // The SMART read finishes within its own function; there is nothing else to review here.
      if (run.task === 'smart_read') continue;
      if (run.task === 'raid_check') {
        const r = raid.find((x) => x.device === run.target);
        if (r && r.state !== 'comprobando') {
          finishRun(deps.db, run.id, r.mismatchCount === 0 ? 'passed' : 'failed', clock(), { mismatchCount: r.mismatchCount });
          changed = true;
        }
        continue;
      }
      const res = await readSmart(run.target);
      if (!res || res.inProgress || res.selfTest === 'running') continue;
      const startHours = (run.details as { startHours?: number } | null)?.startHours;
      const stale = startHours != null && res.lastTestHours != null && res.lastTestHours < startHours;
      if (res.selfTest === 'unknown' || stale) {
        // The disk is not running any test and there is no new result (many NVMe drives keep no log):
        // after a margin, we stop waiting instead of staying "in progress" until the hour limit.
        if (clock() - run.startedAt > IDLE_NO_RESULT_MS) {
          finishRun(deps.db, run.id, 'unknown', clock(), { ...(run.details as object), note: t('maintenance.note.diskIdle') });
          changed = true;
        }
        continue;
      }
      finishRun(deps.db, run.id, res.selfTest, clock(), { ...(run.details as object), reading: res.reading });
      changed = true;
      if (res.selfTest === 'failed') recordEvent(deps.db, { type: 'smart.selftest_failed', target: run.target, severity: 'critical', details: { task: run.task } }, clock());
    }
    if (changed) publishActivity(deps);
  }

  /** Last SMART readings, kept on disk so an update/restart does not leave the disks empty until the next read. */
  const smartCacheFile = join(deps.config.dataDir, 'smart-last.json');
  const SMART_CACHE_MAX_AGE_MS = 48 * 3600_000;

  /** Loads the cached readings (if recent) into the monitor. Call once at startup. Never throws. */
  function loadCachedSmart(): number {
    try {
      const c = JSON.parse(readFileSync(smartCacheFile, 'utf8')) as { at?: number; readings?: SmartReading[] };
      if (!Array.isArray(c.readings) || !c.readings.length || typeof c.at !== 'number' || clock() - c.at > SMART_CACHE_MAX_AGE_MS) return 0;
      deps.monitor?.setExtraSmart(c.readings);
      return c.readings.length;
    } catch {
      return 0;
    }
  }

  function saveCachedSmart(readings: SmartReading[]) {
    try {
      mkdirSync(dirname(smartCacheFile), { recursive: true });
      writeFileSync(smartCacheFile, JSON.stringify({ at: clock(), readings }));
    } catch {
      /* the cache is only an optimization */
    }
  }

  /** SMART read of all disks (every 6 h) for when Glances does not provide it. */
  async function refreshSmart() {
    const id = startRun(deps.db, 'smart_read', 'discos', clock(), { by: 'programado' });
    publishActivity(deps);
    try {
      const readings: SmartReading[] = [];
      for (const d of listDisks(hostSys)) {
        const r = await readSmart(d);
        if (r) readings.push(r.reading);
      }
      if (readings.length) {
        deps.monitor?.setExtraSmart(readings);
        saveCachedSmart(readings);
      }
      finishRun(deps.db, id, readings.length ? 'passed' : 'failed', clock(), { by: 'programado', count: readings.length });
    } catch (e) {
      finishRun(deps.db, id, 'failed', clock(), { by: 'programado', error: t('maintenance.error.smartReadFailed'), detail: (e as Error).message });
    }
    publishActivity(deps);
  }

  /** Launches what is scheduled if it is time (called every few minutes). */
  async function tickSchedule() {
    const s = schedule();
    const now = new Date(clock());
    if (now.getHours() !== s.hour) return;
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const firstWeekdayOfMonth = now.getDay() === s.weekday && now.getDate() <= 7;
    const due: Record<RunTask, boolean> = {
      smart_short: s.smartShort === 'daily',
      smart_long: (s.smartLong === 'weekly' && now.getDay() === s.weekday) || (s.smartLong === 'monthly' && firstWeekdayOfMonth),
      raid_check: s.raidCheck === 'monthly' && firstWeekdayOfMonth,
      smart_read: false,
    };
    // On the day of the long test the short one is not launched (they cannot run at the same time on the same disk).
    if (due.smart_long) due.smart_short = false;
    for (const disk of listDisks(hostSys)) {
      for (const task of ['smart_short', 'smart_long'] as const) {
        if (!due[task] || ranSince(deps.db, task, disk, dayStart) || busy(disk)) continue;
        await startSmartTest(disk, task === 'smart_short' ? 'short' : 'long').catch(() => undefined);
      }
    }
    if (due.raid_check) {
      for (const r of readRaid(hostProc, hostSys)) {
        if (!MD_RE.test(r.device) || ranSince(deps.db, 'raid_check', r.device, dayStart) || busy(r.device)) continue;
        await startRaidCheck(r.device).catch(() => undefined);
      }
    }
  }

  return { schedule, toolsImage, startSmartTest, startRaidCheck, poll, refreshSmart, loadCachedSmart, tickSchedule };
}
export type Maintenance = ReturnType<typeof createMaintenance>;
export { InvalidDeviceError };
