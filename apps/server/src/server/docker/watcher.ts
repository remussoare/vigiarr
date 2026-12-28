import type { AppDeps } from '../../app.js';
import { recordEvent, type Severity } from '../../events/store.js';
import { getMeta, isKnown, syncMeta } from './meta.js';
import { clearManualStop, markManualStop } from './manual-stops.js';
import type { DockerEvent, DockerPort } from './port.js';
import { createDockerService } from './service.js';

export type PanelAction = 'stop' | 'restart' | 'update' | 'delete';
export type PanelActions = Map<string, { action: PanelAction; at: number }>;

const PANEL_WINDOW = 60_000;
const LOOP_WINDOW = 10 * 60_000;
const LOOP_COUNT = 5;
const UNHEALTHY_AFTER = 5 * 60_000;
const OOM_WINDOW = 10_000;
/** Only these events change what is shown (the healthchecks' exec_* do not). */
const STATE_ACTIONS = new Set(['create', 'start', 'die', 'stop', 'kill', 'destroy', 'rename', 'pause', 'unpause', 'restart', 'oom', 'update']);
const BOOT_WINDOW_S = 15 * 60;

/** Called by panel actions so that a stop on our side does not count as a crash. */
export function markPanelAction(deps: AppDeps, name: string, action: PanelAction, now = (deps.clock ?? Date.now)()) {
  deps.panelActions ??= new Map();
  deps.panelActions.set(name, { action, at: now });
}

export function startDockerWatcher(deps: AppDeps & { docker?: DockerPort }, opts: { publishDelayMs?: number } = {}) {
  const docker = deps.docker!;
  const clock = deps.clock ?? Date.now;
  deps.panelActions ??= new Map();
  const service = createDockerService({ ...deps, docker });
  const dies = new Map<string, number[]>();
  const loopReported = new Map<string, number>();
  const oomAt = new Map<string, number>();
  const unhealthySince = new Map<string, number>();
  const unhealthyReported = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  const important = (name: string) => getMeta(deps.db).get(name)?.important ?? false;
  const ev = (type: string, target: string, severity: Severity, details?: unknown) => recordEvent(deps.db, { type, target, severity, details }, clock());

  function schedulePublish() {
    if (timer || !deps.hub?.hasSubscribers('docker.containers')) return;
    timer = setTimeout(async () => {
      timer = undefined;
      try {
        deps.hub?.publish('docker.containers', await service.list({ lanHost: '', refreshStats: false }));
      } catch (e) {
        console.error('Publicar contenedores:', (e as Error).message);
      }
    }, opts.publishDelayMs ?? 500);
  }

  function onEvent(e: DockerEvent) {
    if (e.Type !== 'container') return;
    const name = (e.Actor.Attributes?.name ?? '').replace(/^\//, '');
    if (!name) return;
    // The panel's own tasks and the old container of an update are not "user containers".
    if (e.Actor.Attributes['vigiarr.task'] === 'true' || name.endsWith('-vigiarr-old')) return;
    const now = clock();
    const action = e.Action;
    if (action === 'create' || action === 'start') {
      if (!isKnown(deps.db, name)) {
        syncMeta(deps.db, [name], now);
        if (getMeta(deps.db).get(name)?.status === 'new') ev('container.new', name, 'info', { image: e.Actor.Attributes.image });
      }
      if (action === 'start') {
        unhealthySince.delete(name);
        clearManualStop(deps, name);
      }
    } else if (action === 'stop') {
      markManualStop(deps, name);
    } else if (action === 'oom') {
      oomAt.set(name, now);
    } else if (action === 'die') {
      const mine = deps.panelActions!.get(name);
      const byPanel = mine && now - mine.at < PANEL_WINDOW;
      const exitCode0 = Number(e.Actor.Attributes.exitCode ?? 0) === 0 && (oomAt.get(name) ?? 0) <= now - OOM_WINDOW;
      if (!byPanel && !exitCode0) {
        const oom = (oomAt.get(name) ?? 0) > now - OOM_WINDOW;
        const exitCode = Number(e.Actor.Attributes.exitCode ?? 0);
        ev('container.died', name, important(name) ? 'critical' : 'warning', { exitCode, oom });
        const list = [...(dies.get(name) ?? []), now].filter((t) => t > now - LOOP_WINDOW);
        dies.set(name, list);
        if (list.length >= LOOP_COUNT && !((loopReported.get(name) ?? 0) > now - LOOP_WINDOW)) {
          loopReported.set(name, now);
          ev('container.restart_loop', name, important(name) ? 'critical' : 'warning', { count: list.length, exitCode, oom });
        }
      }
    } else if (action.startsWith('health_status')) {
      if (action.endsWith('unhealthy')) {
        if (!unhealthySince.has(name)) unhealthySince.set(name, now);
      } else {
        unhealthySince.delete(name);
        unhealthyReported.delete(name);
      }
    } else if (action === 'destroy') {
      unhealthySince.delete(name);
      unhealthyReported.delete(name);
      dies.delete(name);
      oomAt.delete(name);
      loopReported.delete(name);
    }
    if (STATE_ACTIONS.has(action) || action.startsWith('health_status')) schedulePublish();
  }

  /** Time-based checks (called every minute). */
  function checkTimers() {
    const now = clock();
    // Cleanup so the maps do not grow without limit.
    for (const [k, v] of dies) {
      const recent = v.filter((t) => t > now - LOOP_WINDOW);
      if (recent.length) dies.set(k, recent);
      else dies.delete(k);
    }
    for (const [k, t] of oomAt) if (t <= now - OOM_WINDOW) oomAt.delete(k);
    for (const [k, t] of loopReported) if (t <= now - LOOP_WINDOW) loopReported.delete(k);
    for (const [k, v] of deps.panelActions!) if (v.at <= now - PANEL_WINDOW) deps.panelActions!.delete(k);
    for (const [name, since] of unhealthySince) {
      if (now - since >= UNHEALTHY_AFTER && !unhealthyReported.has(name)) {
        unhealthyReported.add(name);
        ev('container.unhealthy', name, important(name) ? 'critical' : 'warning', { since });
      }
    }
  }

  /**
   * A few minutes after startup: if the SERVER has just started (not only the panel), alerts about
   * containers with "always" restart that remain stopped. A stopped "unless-stopped" one may be intentional.
   */
  async function checkAfterBoot(hostUptimeSeconds?: number) {
    const latest = deps.monitor?.latest();
    const uptime = hostUptimeSeconds ?? (latest?.glances.available ? latest.glances.snapshot.uptimeSeconds : undefined);
    if (uptime === undefined || uptime > BOOT_WINDOW_S) return;
    try {
      for (const c of await docker.listContainers()) {
        if (c.State === 'running') continue;
        const ins = await docker.inspectContainer(c.Id).catch(() => null);
        const policy = ins?.HostConfig.RestartPolicy?.Name;
        if (policy === 'always') {
          const name = (c.Names[0] ?? c.Id).replace(/^\//, '');
          ev('container.not_started_after_boot', name, important(name) ? 'critical' : 'warning', { state: c.State });
        }
      }
    } catch {
      /* Docker unavailable */
    }
  }

  const unsubscribe = docker.events(onEvent);
  const tick = setInterval(checkTimers, 60_000);
  return {
    stop() {
      unsubscribe();
      clearInterval(tick);
      if (timer) clearTimeout(timer);
    },
    checkTimers,
    checkAfterBoot,
    markPanelAction: (name: string, action: PanelAction) => markPanelAction(deps, name, action),
  };
}
