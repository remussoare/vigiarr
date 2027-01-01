import { and, desc, eq, inArray, lt, not, or, type SQL } from 'drizzle-orm';
import type { ActivityCategory, Role, UserModule } from '@vigiarr/shared';
import type { AppDeps } from '../../app.js';
import { canAccessModule, type PermissionSubject } from '../../auth/permissions.js';
import type { Db } from '../../db/index.js';
import { activityRuns, imageUpdates, maintenanceRuns } from '../../db/schema.js';
import { getSettings } from '../../settings/store.js';
import type { MaintenanceSchedule } from '../maintenance/scheduler.js';
import type { MaintenanceRun } from '../maintenance/runs.js';
import type { DockerPort } from '../docker/port.js';
import { isSelfContainer } from '../docker/model.js';
import { t, type MessageKey } from '../../i18n/index.js';

/**
 * Activity center: panel actions with their steps (update, roll back, delete, clean up)
 * plus scheduled task launches. Live through the hub's `activity.now` topic.
 */

export type ActivityKind = 'update' | 'rollback' | 'delete' | 'clean' | 'project_build' | 'project_deploy' | 'project_operation' | 'casa' | 'media' | 'recover' | 'backup';
/** `neutral`: neither success nor failure (a test that could not be launched or gave no result in time). */
export type ActivityStatus = 'running' | 'passed' | 'failed' | 'neutral';
export interface ActivityStep {
  label: string;
  at: number;
  /** null = step in progress (the last one). */
  ok: boolean | null;
}

export interface ActivityItem {
  id: string;
  source: 'panel' | 'scheduled';
  kind: string;
  target?: string | null;
  title: string;
  status: ActivityStatus;
  /** Name of whoever launched it (null = scheduled). */
  by: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** Panel actions only. */
  steps?: ActivityStep[] | null;
  error?: string | null;
  /** Status text when `neutral` ("Could not be launched", "No result in time"). */
  statusLabel?: string | null;
  /** Extras (e.g. {freedBytes} from a cleanup). */
  details?: Record<string, unknown> | null;
}

export interface ScheduledJob {
  key: 'smart_short' | 'smart_long' | 'raid_check' | 'updates' | 'smart_read';
  title: string;
  cadence: string;
  active: boolean;
  nextAt: number | null;
  lastAt: number | null;
  lastStatus: 'passed' | 'failed' | 'neutral' | 'running' | null;
  lastDurationMs: number | null;
}

export interface ActivityFeed {
  running: ActivityItem[];
  scheduled: ScheduledJob[];
  history: ActivityItem[];
  more: boolean;
  /** Server time zone: the times in "Scheduled" are computed and shown in it. */
  tz: string;
}

/** History is kept for 30 days. */
const RETENTION_MS = 30 * 24 * 3600_000;
const CHECK_EVERY_MS = 6 * 3600_000;
const SMART_READ_EVERY_MS = 6 * 3600_000;
const dayName = (n: number) => t(`activity.day.${n}` as MessageKey);

type Deps = Pick<AppDeps, 'db' | 'hub' | 'clock'>;

const nowOf = (deps: Deps) => (deps.clock ?? Date.now)();

/** Pruning costs one DELETE per table: at most once an hour per database. */
const PRUNE_EVERY_MS = 3600_000;
const lastPrune = new WeakMap<Db, number>();

function prune(db: Db, now: number): void {
  const last = lastPrune.get(db);
  if (last !== undefined && now - last < PRUNE_EVERY_MS) return;
  lastPrune.set(db, now);
  db.delete(activityRuns).where(lt(activityRuns.startedAt, now - RETENTION_MS)).run();
  db.delete(maintenanceRuns).where(lt(maintenanceRuns.startedAt, now - RETENTION_MS)).run();
}

/**
 * Time limit in progress per panel action type. Past the limit, the sweep marks it as
 * "no response": the task was lost (hung promise, Docker or Home Assistant not answering).
 * Home and media are a single call; Docker may pull large images; a
 * project may build images for quite a while.
 */
const MAX_PANEL_MS: Record<ActivityKind, number> = {
  casa: 2 * 60_000,
  media: 5 * 60_000,
  delete: 15 * 60_000,
  clean: 15 * 60_000,
  update: 30 * 60_000,
  rollback: 30 * 60_000,
  project_operation: 30 * 60_000,
  recover: 15 * 60_000,
  project_deploy: 60 * 60_000,
  project_build: 60 * 60_000,
  backup: 60 * 60_000,
};

/** Marks as failed the panel actions that have been in progress too long. Returns how many. */
export function sweepStaleActivity(deps: Deps): number {
  const now = nowOf(deps);
  let n = 0;
  for (const r of deps.db.select().from(activityRuns).where(eq(activityRuns.status, 'running')).all()) {
    if (now - r.startedAt <= (MAX_PANEL_MS[r.kind] ?? 30 * 60_000)) continue;
    const steps = [...((r.steps ?? []) as ActivityStep[])];
    const last = steps[steps.length - 1];
    if (last && last.ok === null) last.ok = false;
    deps.db.update(activityRuns).set({ steps, status: 'failed', finishedAt: now, error: t('activity.error.noResponse') }).where(and(eq(activityRuns.id, r.id), eq(activityRuns.status, 'running'))).run();
    n++;
  }
  if (n) publishActivity(deps);
  return n;
}

export interface ActivityHandle {
  id: number;
  /** Starts a step (the previous one is marked as done). */
  step(label: string): void;
  /** Updates the label of the current in-progress step (e.g. live download MB progress). */
  updateStep(label: string): void;
  done(details?: Record<string, unknown>): void;
  fail(error: string, details?: Record<string, unknown>): void;
}

function read(id: number, db: Db) {
  return db.select().from(activityRuns).where(eq(activityRuns.id, id)).get();
}

/** Records a panel action and returns its step handler. Publishes `activity.now` on every change. */
export function startActivityRun(
  deps: Deps,
  opts: { kind: ActivityKind; target: string; userId: number | null; by: string | null; details?: Record<string, unknown> },
): ActivityHandle {
  const now = nowOf(deps);
  prune(deps.db, now);
  const id = deps.db
    .insert(activityRuns)
    .values({ kind: opts.kind, target: opts.target, status: 'running', userId: opts.userId, by: opts.by, startedAt: now, steps: [], details: opts.details ?? null })
    .returning({ id: activityRuns.id })
    .get().id;
  publishActivity(deps);
  const save = (patch: Partial<typeof activityRuns.$inferInsert>) => {
    deps.db.update(activityRuns).set(patch).where(eq(activityRuns.id, id)).run();
    publishActivity(deps);
  };
  const closeStep = (steps: ActivityStep[]) => {
    const last = steps[steps.length - 1];
    if (last && last.ok === null) last.ok = true;
  };
  return {
    id,
    step(label: string) {
      const row = read(id, deps.db);
      if (!row || row.status !== 'running') return;
      const steps = [...((row.steps ?? []) as ActivityStep[])];
      closeStep(steps);
      steps.push({ label, at: nowOf(deps), ok: null });
      save({ steps });
    },
    updateStep(label: string) {
      const row = read(id, deps.db);
      if (!row || row.status !== 'running') return;
      const steps = [...((row.steps ?? []) as ActivityStep[])];
      const last = steps[steps.length - 1];
      if (!last || last.ok !== null || last.label === label) return;
      steps[steps.length - 1] = { ...last, label };
      save({ steps });
    },
    done(details?: Record<string, unknown>) {
      const row = read(id, deps.db);
      if (!row || row.status !== 'running') return;
      const steps = [...((row.steps ?? []) as ActivityStep[])];
      closeStep(steps);
      save({ steps, status: 'passed', finishedAt: nowOf(deps), ...(details ? { details: { ...((row.details ?? {}) as object), ...details } } : {}) });
    },
    fail(error: string, details?: Record<string, unknown>) {
      const row = read(id, deps.db);
      if (!row || row.status !== 'running') return;
      const steps = [...((row.steps ?? []) as ActivityStep[])];
      const last = steps[steps.length - 1];
      if (last && last.ok === null) last.ok = false;
      save({ steps, status: 'failed', finishedAt: nowOf(deps), error, ...(details ? { details: { ...((row?.details ?? {}) as object), ...details } } : {}) });
    },
  };
}

/** Publishes right away, without waiting: the full feed to the admin and a filtered, sanitized one to the family. */
export function publishActivityNow(deps: Deps): void {
  const hub = deps.hub;
  if (!hub) return;
  try {
    if (hub.hasSubscribers('activity.now', 'admin')) hub.publish('activity.now', activityFeed(deps, 'admin', { historyLimit: 20 }), 'admin');
    if (hub.hasSubscribers('activity.now', 'family')) {
      if (hub.publishForClient) {
        hub.publishForClient('activity.now', (c) => activityFeed(deps, 'family', { historyLimit: 20, user: c.user }), 'family');
      } else {
        hub.publish('activity.now', activityFeed(deps, 'family', { historyLimit: 20 }), 'family');
      }
    }
  } catch (e) {
    console.error('Actividad:', (e as Error).message);
  }
}

/** A Home action changes three times (start, step, end): consecutive publications are merged into one. */
const PUBLISH_DEBOUNCE_MS = 150;
const pendingPublish = new WeakMap<object, { timer: ReturnType<typeof setTimeout>; deps: Deps }>();

/** Requests publishing the state on `activity.now` (grouped within a short moment). */
export function publishActivity(deps: Deps): void {
  const hub = deps.hub;
  if (!hub || pendingPublish.has(hub)) return;
  const timer = setTimeout(() => flushActivity(deps), PUBLISH_DEBOUNCE_MS);
  timer.unref?.();
  pendingPublish.set(hub, { timer, deps });
}

/** Publishes now whatever is pending (if anything). */
export function flushActivity(deps: Deps): void {
  const hub = deps.hub;
  const p = hub && pendingPublish.get(hub);
  if (!p) return;
  clearTimeout(p.timer);
  pendingPublish.delete(hub);
  publishActivityNow(p.deps);
}

/**
 * On startup: closes the runs left in progress because the process died midway
 * (typical: a self-update). For self-update the own digest is verified:
 * if it matches the expected one (or the image changed), it went fine; otherwise it failed.
 * The end time is the startup time (the real one is unknown).
 */
export async function reconcileActivityRuns(deps: Deps & { docker: DockerPort }): Promise<{ closed: number }> {
  const now = nowOf(deps);
  reconcileSmartReads(deps);
  const running = deps.db.select().from(activityRuns).where(eq(activityRuns.status, 'running')).all();
  if (!running.length) return { closed: 0 };
  let own: string | null = null;
  try {
    const list = await deps.docker.listContainers();
    own = list.find((c) => isSelfContainer(c, deps.docker.selfId()))?.ImageID ?? null;
  } catch {
    /* no Docker: they are marked anyway */
  }
  let closed = 0;
  for (const r of running) {
    const steps = [...((r.steps ?? []) as ActivityStep[])];
    const details = (r.details ?? {}) as { expectedDigest?: string; fromDigest?: string };
    let status: ActivityStatus = 'failed';
    let error: string | null = t('activity.error.interruptedByRestart');
    if (r.target === 'container:vigiarr' && (r.kind === 'update' || r.kind === 'rollback')) {
      if (details.expectedDigest && own === details.expectedDigest) {
        status = 'passed';
        error = null;
      } else if (details.fromDigest && own && own !== details.fromDigest) {
        status = 'passed';
        error = null;
      } else {
        error = t('activity.error.resultNotConfirmed');
      }
    }
    const last = steps[steps.length - 1];
    if (last && last.ok === null) last.ok = status === 'passed';
    deps.db.update(activityRuns).set({ steps, status, finishedAt: now, error }).where(eq(activityRuns.id, r.id)).run();
    closed++;
  }
  publishActivity(deps);
  return { closed };
}

/**
 * The SMART read lives and dies inside the process: if it was left in progress, nothing closes it.
 * Disk tests and checks do resume on their own (`poll` reviews them), those are not touched.
 */
function reconcileSmartReads(deps: Deps): void {
  const now = nowOf(deps);
  const stuck = deps.db.select().from(maintenanceRuns).where(and(eq(maintenanceRuns.status, 'running'), eq(maintenanceRuns.task, 'smart_read'))).all();
  for (const r of stuck) {
    deps.db.update(maintenanceRuns).set({ status: 'unknown', finishedAt: now, details: { ...((r.details ?? {}) as object), note: t('activity.note.smartReadRestart') } }).where(eq(maintenanceRuns.id, r.id)).run();
  }
  if (stuck.length) publishActivity(deps);
}

const splitTarget = (target: string): [string, string] => {
  const i = target.indexOf(':');
  return i < 0 ? ['container', target] : [target.slice(0, i), target.slice(i + 1)];
};
const shortImage = (ref: string) => (ref.startsWith('sha256:') ? `${ref.slice(0, 19)}…` : ref);

function panelTitle(kind: ActivityKind, target: string, details?: Record<string, unknown> | null): string {
  if (kind === 'casa' || kind === 'media') return String(details?.title ?? target);
  const [scope, name] = splitTarget(target);
  if (kind === 'recover') return String(details?.title ?? t('activity.title.recover', { name }));
  if (kind === 'backup') return t('activity.title.backup', { name });
  if (kind === 'clean') return target === 'docker:volumes' ? t('activity.title.cleanVolumes') : t('activity.title.cleanDocker');
  if (kind === 'project_deploy') return t('activity.title.projectDeploy', { name });
  if (kind === 'project_build') return t('activity.title.projectBuild', { name });
  if (kind === 'project_operation') return t('activity.title.projectOperation', { name });
  if (kind === 'update') return t('activity.title.update', { name });
  if (kind === 'rollback') return t('activity.title.rollback', { name });
  if (scope === 'image') return t('activity.title.deleteImage', { name: shortImage(name) });
  if (scope === 'volume') return t('activity.title.deleteVolume', { name });
  if (scope === 'network') return t('activity.title.deleteNetwork', { name });
  return t('activity.title.deleteContainer', { name });
}

type PanelRow = typeof activityRuns.$inferSelect;
function panelItem(r: PanelRow): ActivityItem {
  return {
    id: `a${r.id}`,
    source: 'panel',
    kind: r.kind,
    target: r.target,
    title: panelTitle(r.kind, r.target, r.details),
    status: r.status,
    by: r.by,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    steps: r.steps,
    error: r.error,
    details: r.details,
  };
}

const MAINT_TITLE: Record<MaintenanceRun['task'], (target: string) => string> = {
  smart_short: (target) => t('activity.maint.smartShort', { target }),
  smart_long: (target) => t('activity.maint.smartLong', { target }),
  raid_check: (target) => t('activity.maint.raidCheck', { target }),
  smart_read: () => t('activity.maint.smartRead'),
};
/** `not_started` and `unknown` are not a disk failure: neither success nor failure. */
const NEUTRAL_LABEL: Partial<Record<MaintenanceRun['status'], () => string>> = { not_started: () => t('activity.status.notStarted'), unknown: () => t('activity.status.unknown') };
function maintenanceStatus(r: MaintenanceRun): ActivityStatus {
  return r.status === 'running' ? 'running' : r.status === 'passed' ? 'passed' : NEUTRAL_LABEL[r.status] ? 'neutral' : 'failed';
}
function maintenanceItem(r: MaintenanceRun): ActivityItem {
  const status = maintenanceStatus(r);
  const details = (r.details ?? {}) as { by?: string; error?: string; detail?: string };
  return {
    id: `m${r.id}`,
    source: 'scheduled',
    kind: r.task,
    target: r.target,
    title: MAINT_TITLE[r.task](r.target),
    status,
    statusLabel: status === 'neutral' ? NEUTRAL_LABEL[r.status]?.() ?? null : null,
    by: details.by ?? null,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    steps: null,
    // `detail` is smartctl or Docker output: only the admin sees it (the family loses it in `saneForFamily`).
    error: status === 'failed' || status === 'neutral' ? (details.error ?? null) : null,
    details: details.detail ? { detail: details.detail } : null,
  };
}

/** Times are computed with the process time zone (TZ variable), the same one the disk scheduler uses. */
const serverTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
/** Next time (ms) of a daily / weekly / monthly hour (same local rule as the scheduler). */
function nextDaily(hour: number, now: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function nextWeekly(weekday: number, hour: number, now: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  let add = (weekday - d.getDay() + 7) % 7;
  if (add === 0 && d.getTime() <= now) add = 7;
  d.setDate(d.getDate() + add);
  return d.getTime();
}
function nextMonthly(weekday: number, hour: number, now: number): number {
  const d = new Date(now);
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const add = (weekday - first.getDay() + 7) % 7;
  first.setDate(1 + add);
  first.setHours(hour, 0, 0, 0);
  if (first.getTime() <= now) {
    const n = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const add2 = (weekday - n.getDay() + 7) % 7;
    n.setDate(1 + add2);
    n.setHours(hour, 0, 0, 0);
    return n.getTime();
  }
  return first.getTime();
}

function lastRun(db: Db, task: MaintenanceRun['task']): MaintenanceRun | undefined {
  return db.select().from(maintenanceRuns).where(eq(maintenanceRuns.task, task)).orderBy(desc(maintenanceRuns.startedAt), desc(maintenanceRuns.id)).limit(1).get();
}
const runStatus = (r: MaintenanceRun | undefined): ScheduledJob['lastStatus'] => (r ? (maintenanceStatus(r) as ScheduledJob['lastStatus']) : null);

/** Scheduled tasks with their cadence and when they last ran. */
export function scheduledJobs(deps: Pick<AppDeps, 'db' | 'clock'>): ScheduledJob[] {
  const s: MaintenanceSchedule = { smartShort: 'daily', smartLong: 'weekly', raidCheck: 'off', hour: 3, weekday: 0, ...(getSettings(deps.db).maintenance ?? {}) };
  const now = nowOf(deps);
  const last = (task: MaintenanceRun['task']) => lastRun(deps.db, task);
  const dur = (r: MaintenanceRun | undefined) => (r?.finishedAt && r.finishedAt > r.startedAt ? r.finishedAt - r.startedAt : null);
  const short = last('smart_short');
  const long = last('smart_long');
  const raid = last('raid_check');
  const read = last('smart_read');
  const checked = deps.db.select({ at: imageUpdates.checkedAt }).from(imageUpdates).all().map((r) => r.at ?? 0);
  const updatesAt = checked.length ? Math.max(...checked) : null;
  return [
    {
      key: 'smart_short', title: t('activity.job.smartShort'), cadence: t('activity.cadence.daily', { hour: hh(s.hour) }),
      active: s.smartShort === 'daily', nextAt: s.smartShort === 'daily' ? nextDaily(s.hour, now) : null,
      lastAt: short?.startedAt ?? null, lastStatus: runStatus(short), lastDurationMs: dur(short),
    },
    {
      key: 'smart_long', title: t('activity.job.smartLong'),
      cadence: t(s.smartLong === 'monthly' ? 'activity.cadence.monthly' : 'activity.cadence.weekly', { day: dayName(s.weekday), hour: hh(s.hour) }),
      active: s.smartLong !== 'off', nextAt: s.smartLong === 'off' ? null : s.smartLong === 'monthly' ? nextMonthly(s.weekday, s.hour, now) : nextWeekly(s.weekday, s.hour, now),
      lastAt: long?.startedAt ?? null, lastStatus: runStatus(long), lastDurationMs: dur(long),
    },
    {
      key: 'raid_check', title: t('activity.job.raidCheck'), cadence: t('activity.cadence.monthly', { day: dayName(s.weekday), hour: hh(s.hour) }),
      active: s.raidCheck !== 'off', nextAt: s.raidCheck !== 'off' ? nextMonthly(s.weekday, s.hour, now) : null,
      lastAt: raid?.startedAt ?? null, lastStatus: runStatus(raid), lastDurationMs: dur(raid),
    },
    {
      key: 'updates', title: t('activity.job.updates'), cadence: t('activity.cadence.every6hPerImage'),
      active: true, nextAt: updatesAt ? updatesAt + CHECK_EVERY_MS : null,
      lastAt: updatesAt, lastStatus: updatesAt ? 'passed' : null, lastDurationMs: null,
    },
    {
      key: 'smart_read', title: t('activity.job.smartRead'), cadence: t('activity.cadence.every6h'),
      active: true, nextAt: read?.startedAt ? read.startedAt + SMART_READ_EVERY_MS : null,
      lastAt: read?.startedAt ?? null, lastStatus: runStatus(read), lastDurationMs: dur(read),
    },
  ];
}

/** All categories with their SQL condition on `activity_runs` (self-update counts as Server). */
const DOCKER_KINDS: ActivityKind[] = ['update', 'rollback', 'delete', 'clean', 'recover'];
const PROJECT_KINDS: ActivityKind[] = ['project_build', 'project_deploy', 'project_operation'];
const SELF_TARGET = 'container:vigiarr';

function panelCondition(cats: ReadonlySet<ActivityCategory>): SQL | undefined {
  const selfUpdate = and(inArray(activityRuns.kind, ['update', 'rollback']), eq(activityRuns.target, SELF_TARGET))!;
  const parts: SQL[] = [];
  if (cats.has('casa')) parts.push(eq(activityRuns.kind, 'casa'));
  if (cats.has('multimedia')) parts.push(eq(activityRuns.kind, 'media'));
  if (cats.has('docker')) parts.push(and(inArray(activityRuns.kind, DOCKER_KINDS), not(selfUpdate))!);
  if (cats.has('proyectos')) parts.push(inArray(activityRuns.kind, PROJECT_KINDS));
  if (cats.has('servidor')) parts.push(or(selfUpdate, eq(activityRuns.kind, 'backup'))!);
  return or(...parts);
}

const ALL_CATEGORIES: ReadonlySet<ActivityCategory> = new Set(['casa', 'multimedia', 'docker', 'proyectos', 'servidor']);

/** What the family can see of a row: no technical details, command output or raw errors. */
function saneForFamily(i: ActivityItem): ActivityItem {
  const freed = i.kind === 'clean' ? i.details?.freedBytes : undefined;
  return {
    ...i,
    // Only panel actions carry an `error` already prepared as text; maintenance is smartctl or Docker output.
    error: i.source === 'panel' ? i.error : null,
    details: typeof freed === 'number' ? { freedBytes: freed } : null,
  };
}

/** History order: most recent first; at equal time, by id letter (m before a) and descending number. */
const idKey = (id: string): [string, number] => [id[0], Number(id.slice(1))];
const newerFirst = (a: ActivityItem, b: ActivityItem) => {
  if (a.startedAt !== b.startedAt) return b.startedAt - a.startedAt;
  const [la, na] = idKey(a.id);
  const [lb, nb] = idKey(b.id);
  return la === lb ? nb - na : la < lb ? 1 : -1;
};

/** Rows after the cursor (startedAt, id) in that order, for the table with letter `letter`. */
function afterCursor(startedAt: typeof activityRuns.startedAt | typeof maintenanceRuns.startedAt, idCol: typeof activityRuns.id | typeof maintenanceRuns.id, letter: 'a' | 'm', before: number, beforeId?: string): SQL {
  const m = beforeId ? /^([am])(\d+)$/.exec(beforeId) : null;
  if (!m) return lt(startedAt, before);
  const [, cl, cn] = m;
  // With the same time: the table equal to the cursor continues by id; the "lower" one (a if the cursor is m) comes in whole; the "higher" one already went out.
  if (letter === cl) return or(lt(startedAt, before), and(eq(startedAt, before), lt(idCol, Number(cn))))!;
  if (letter < cl) return or(lt(startedAt, before), eq(startedAt, before))!;
  return lt(startedAt, before);
}

/** Drawer history filters: successes, failures or only automatic (scheduled). */
export type ActivityFilter = 'passed' | 'failed' | 'scheduled';

/**
 * Activity center state: in progress + scheduled + history (panel actions and scheduled launches).
 * History is paginated with a cursor (`before` = startedAt + `beforeId` = id) and reads only `limit + 1` rows per table.
 * The family only sees the categories of the `activityFamily` setting and never technical details.
 */
const ACTIVITY_CAT_MODULE: Record<ActivityCategory, UserModule> = {
  casa: 'casa',
  multimedia: 'multimedia',
  docker: 'docker',
  proyectos: 'docker',
  servidor: 'servidor',
};

export function activityFeed(
  deps: Pick<AppDeps, 'db' | 'clock'>,
  role: Role,
  opts: { historyLimit?: number; before?: number; beforeId?: string; filter?: ActivityFilter; user?: PermissionSubject } = {},
): ActivityFeed {
  const { db } = deps;
  const limit = Math.min(Math.max(opts.historyLimit ?? 20, 1), 50);
  const admin = role === 'admin';
  const rawFamilyCats = getSettings(db).activityFamily ?? [];
  const cats: ReadonlySet<ActivityCategory> = admin
    ? ALL_CATEGORIES
    : new Set(
        opts.user
          ? rawFamilyCats.filter((c) => canAccessModule(opts.user, ACTIVITY_CAT_MODULE[c]))
          : rawFamilyCats,
      );
  const panelCond = panelCondition(cats);
  const withMaint = cats.has('servidor');
  const hasBefore = opts.before !== undefined && opts.before > 0;

  const panelRows = (extra: SQL | undefined, max?: number) => {
    if (!panelCond) return [];
    const q = db.select().from(activityRuns).where(and(panelCond, extra)).orderBy(desc(activityRuns.startedAt), desc(activityRuns.id));
    return (max ? q.limit(max) : q).all();
  };
  const maintRows = (extra: SQL | undefined, max?: number) => {
    if (!withMaint) return [];
    const q = db.select().from(maintenanceRuns).where(extra).orderBy(desc(maintenanceRuns.startedAt), desc(maintenanceRuns.id));
    return (max ? q.limit(max) : q).all();
  };

  const runningRows = [...panelRows(eq(activityRuns.status, 'running')).map(panelItem), ...maintRows(eq(maintenanceRuns.status, 'running')).map(maintenanceItem)].sort(newerFirst);
  // The drawer filter is applied here: otherwise "Show more" brought 20 rows of which perhaps none met the filter.
  const f = opts.filter;
  const pc = and(
    not(eq(activityRuns.status, 'running')),
    f === 'passed' ? eq(activityRuns.status, 'passed') : f === 'failed' ? eq(activityRuns.status, 'failed') : undefined,
    hasBefore ? afterCursor(activityRuns.startedAt, activityRuns.id, 'a', opts.before!, opts.beforeId) : undefined,
  );
  const mc = and(
    not(eq(maintenanceRuns.status, 'running')),
    f === 'passed' ? eq(maintenanceRuns.status, 'passed') : f === 'failed' ? inArray(maintenanceRuns.status, ['failed', 'aborted']) : undefined,
    hasBefore ? afterCursor(maintenanceRuns.startedAt, maintenanceRuns.id, 'm', opts.before!, opts.beforeId) : undefined,
  );
  const panelHist = f === 'scheduled' ? [] : panelRows(pc, limit + 1).map(panelItem);
  const hist = [...panelHist, ...maintRows(mc, limit + 1).map(maintenanceItem)].sort(newerFirst);
  const clean = admin ? (i: ActivityItem) => i : saneForFamily;
  return {
    running: runningRows.map(clean),
    scheduled: withMaint ? scheduledJobs(deps) : [],
    history: hist.slice(0, limit).map(clean),
    more: hist.length > limit,
    tz: serverTz(),
  };
}
