import { Readable } from 'node:stream';
import type { HaEnergyPrefs, HaPort, HaSnapshot, HaState, HaStatus } from './ha-types.js';
import { emptySnapshot } from './ha-types.js';

export type { HaPort, HaSnapshot, HaState, HaEnergyPrefs } from './ha-types.js';

export interface HaClientOpts {
  getConn: () => { url: string; apiKey: string | null } | undefined;
  WebSocketImpl?: typeof WebSocket;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  /** Minimum/maximum wait between reconnections (1 s → 30 s by default). */
  minBackoffMs?: number;
  maxBackoffMs?: number;
  /** Wait after a rejected token before trying again (60 s by default). */
  authRetryMs?: number;
  /** Maximum time for a command (20 s by default). */
  requestTimeoutMs?: number;
  /** Maximum time from opening the socket to being fully loaded; a silent socket is closed and retried (30 s by default). */
  handshakeTimeoutMs?: number;
  /** Periodic full state resync while connected (45 s by default; 0 disables). Recovers missed events after Z-Wave/Zigbee restarts. */
  resyncIntervalMs?: number;
  /** WebSocket ping keepalive interval (30 s by default; 0 disables). Detects silent half-open sockets. */
  pingIntervalMs?: number;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

const wsUrl = (base: string) => base.replace(/\/+$/, '').replace(/^http/i, 'ws') + '/api/websocket';

/** A single WebSocket connection to Home Assistant: states, registries and commands. The token never leaves here. */
export function createHaClient(opts: HaClientOpts): HaPort {
  const WS = opts.WebSocketImpl ?? (globalThis.WebSocket as typeof WebSocket);
  const doFetch = opts.fetchImpl ?? fetch;
  const minBackoff = opts.minBackoffMs ?? 1000;
  const maxBackoff = opts.maxBackoffMs ?? 30_000;
  const authRetry = opts.authRetryMs ?? 60_000;
  const reqTimeout = opts.requestTimeoutMs ?? 20_000;
  const handshakeTimeout = opts.handshakeTimeoutMs ?? 30_000;
  const resyncInterval = opts.resyncIntervalMs ?? 45_000;
  const pingInterval = opts.pingIntervalMs ?? 30_000;

  let snap: HaSnapshot = emptySnapshot();
  let st: HaStatus = 'unset';
  let sock: WebSocket | undefined;
  let backoff = minBackoff;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let resyncTimer: ReturnType<typeof setInterval> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let regTimer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 1;
  let generation = 0;
  let running = false;
  const pending = new Map<number, Pending>();
  const changeCbs = new Set<(s: HaState) => void>();
  const statusCbs = new Set<() => void>();
  const notifyStatus = () => {
    for (const cb of statusCbs) cb();
  };
  const setStatus = (s: HaStatus) => {
    if (st === s) return;
    st = s;
    notifyStatus();
  };

  function clearConnTimers() {
    clearTimeout(handshakeTimer);
    clearTimeout(regTimer);
    clearInterval(resyncTimer);
    clearInterval(pingTimer);
    regTimer = undefined;
    resyncTimer = undefined;
    pingTimer = undefined;
  }

  function failPending(reason: string) {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function send(msg: Record<string, unknown>, s = sock): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!s || s.readyState !== 1) return reject(new Error('ha_down'));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('ha_timeout'));
      }, reqTimeout);
      pending.set(id, { resolve, reject, timer });
      s.send(JSON.stringify({ ...msg, id }));
    });
  }

  async function loadRegistries(s: WebSocket) {
    const [areas, floors, devices, entities] = await Promise.all([
      send({ type: 'config/area_registry/list' }, s),
      send({ type: 'config/floor_registry/list' }, s),
      send({ type: 'config/device_registry/list' }, s),
      send({ type: 'config/entity_registry/list' }, s),
    ]);
    snap = { ...snap, areas, floors, devices, entities };
  }

  async function refreshStates(s: WebSocket, gen: number): Promise<boolean> {
    const states = (await send({ type: 'get_states' }, s)) as HaState[];
    if (gen !== generation) return false;
    const prev = snap.states;
    const next: Record<string, HaState> = {};
    let changed = Object.keys(prev).length !== states.length;
    for (const x of states) {
      next[x.entity_id] = x;
      if (!changed) {
        const old = prev[x.entity_id];
        if (!old || old.state !== x.state || old.last_updated !== x.last_updated) changed = true;
      }
    }
    snap = { ...snap, states: next };
    return changed;
  }

  async function initialLoad(s: WebSocket, gen: number) {
    const [states] = await Promise.all([send({ type: 'get_states' }, s), loadRegistries(s)]);
    if (gen !== generation) return;
    const map: Record<string, HaState> = {};
    for (const x of states as HaState[]) map[x.entity_id] = x;
    snap = { ...snap, states: map };
    await send({ type: 'subscribe_events', event_type: 'state_changed' }, s);
    for (const t of ['area_registry_updated', 'entity_registry_updated', 'device_registry_updated', 'floor_registry_updated']) await send({ type: 'subscribe_events', event_type: t }, s);
    send({ type: 'get_config' }, s)
      .then((c) => {
        snap = { ...snap, config: { version: c.version ?? '', locationName: c.location_name ?? '' } };
      })
      .catch(() => undefined);
    backoff = minBackoff;
    if (gen === generation) {
      clearTimeout(handshakeTimer);
      setStatus('connected');
      if (resyncInterval > 0) {
        clearInterval(resyncTimer);
        resyncTimer = setInterval(() => {
          if (gen !== generation || sock !== s || st !== 'connected') return;
          refreshStates(s, gen).then((changed) => { if (changed && gen === generation) notifyStatus(); }).catch(() => undefined);
        }, resyncInterval);
        resyncTimer.unref?.();
      }
      if (pingInterval > 0) {
        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (gen !== generation || sock !== s || st !== 'connected') return;
          send({ type: 'ping' }, s).catch(() => {
            if (gen === generation && sock === s) {
              try { s.close(); } catch { /* already closed */ }
            }
          });
        }, pingInterval);
        pingTimer.unref?.();
      }
    }
  }

  function scheduleRetry(ms: number) {
    if (!running) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, ms);
  }

  function connect() {
    if (!running) return;
    clearTimeout(retryTimer);
    const conn = opts.getConn();
    if (!conn || !conn.url || !conn.apiKey) {
      setStatus('unset');
      return;
    }
    const gen = ++generation;
    setStatus(st === 'connected' ? 'connecting' : st === 'down' ? 'down' : 'connecting');
    let s: WebSocket;
    try {
      s = new WS(wsUrl(conn.url));
    } catch {
      setStatus('down');
      scheduleRetry(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
      return;
    }
    sock = s;
    let invalid = false;
    // Home Assistant can accept the socket while it is still booting and never greet: do not wait forever.
    clearTimeout(handshakeTimer);
    handshakeTimer = setTimeout(() => {
      if (gen === generation && st !== 'connected') {
        try { s.close(); } catch { /* already closed */ }
        // a half-open socket may never emit close: force the retry ourselves
        if (gen === generation && sock === s) onClosed();
      }
    }, handshakeTimeout);
    s.onmessage = (ev: MessageEvent) => {
      if (gen !== generation) return;
      let m: any;
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      switch (m.type) {
        case 'auth_required':
          s.send(JSON.stringify({ type: 'auth', access_token: conn.apiKey }));
          return;
        case 'auth_ok':
          initialLoad(s, gen).catch(() => {
            try { s.close(); } catch { /* ya cerrado */ }
          });
          return;
        case 'auth_invalid':
          invalid = true;
          setStatus('down');
          try { s.close(); } catch { /* ya cerrado */ }
          return;
        case 'pong': {
          const p = pending.get(m.id);
          if (!p) return;
          pending.delete(m.id);
          clearTimeout(p.timer);
          p.resolve(true);
          return;
        }
        case 'result': {
          const p = pending.get(m.id);
          if (!p) return;
          pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.success) p.resolve(m.result);
          else p.reject(new Error(m.error?.code ?? 'ha_error'));
          return;
        }
        case 'event': {
          const ev2 = m.event;
          if (ev2?.event_type === 'state_changed') {
            const ns = ev2.data?.new_state as HaState | null;
            const id = ev2.data?.entity_id as string;
            if (ns) {
              snap = { ...snap, states: { ...snap.states, [ns.entity_id]: ns } };
              for (const cb of changeCbs) cb(ns);
            } else if (id) {
              const { [id]: _gone, ...rest } = snap.states;
              snap = { ...snap, states: rest };
              for (const cb of changeCbs) cb({ entity_id: id, state: 'unavailable', attributes: {} });
            }
          } else if (typeof ev2?.event_type === 'string' && ev2.event_type.endsWith('_registry_updated')) {
            clearTimeout(regTimer);
            regTimer = setTimeout(() => {
              if (gen !== generation || sock !== s) return;
              Promise.all([loadRegistries(s), refreshStates(s, gen)])
                .then(() => { if (gen === generation) notifyStatus(); })
                .catch(() => undefined);
            }, 400);
          }
          return;
        }
      }
    };
    const onClosed = () => {
      if (gen !== generation) return;
      clearConnTimers();
      sock = undefined;
      failPending('ha_down');
      if (invalid) {
        setStatus('down');
        scheduleRetry(authRetry);
        return;
      }
      setStatus('down');
      scheduleRetry(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
    };
    s.onclose = onClosed;
    s.onerror = () => {
      /* the close arrives later; the retry happens there */
    };
  }

  function teardown() {
    generation++;
    clearTimeout(retryTimer);
    clearConnTimers();
    failPending('ha_down');
    const s = sock;
    sock = undefined;
    try { s?.close(); } catch { /* ya cerrado */ }
  }

  const httpBase = () => opts.getConn()?.url.replace(/\/+$/, '') ?? '';
  const iso = (ms: number) => new Date(ms).toISOString();
  const num = (v: unknown): number | null => {
    const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
    return Number.isFinite(n) && v !== '' ? n : null;
  };

  return {
    status: () => st,
    snapshot: () => snap,
    onChange(cb) {
      changeCbs.add(cb);
      return () => changeCbs.delete(cb);
    },
    onStatus(cb) {
      statusCbs.add(cb);
      return () => statusCbs.delete(cb);
    },
    async callService(domain, service, data, entityId) {
      await send({ type: 'call_service', domain, service, service_data: data, target: { entity_id: entityId } });
    },
    async history(entityIds, startMs, endMs) {
      if (!entityIds.length) return {};
      const r = (await send({ type: 'history/history_during_period', start_time: iso(startMs), end_time: iso(endMs), entity_ids: entityIds, minimal_response: true, no_attributes: true, significant_changes_only: false })) as Record<string, { s?: string; state?: string; lu?: number; lc?: number; last_updated?: number | string }[]>;
      const out: Record<string, [number, number | null][]> = {};
      for (const [id, rows] of Object.entries(r ?? {})) {
        out[id] = rows.map((x) => {
          const t = x.lu ?? x.lc ?? (typeof x.last_updated === 'number' ? x.last_updated : x.last_updated ? Date.parse(x.last_updated) / 1000 : startMs / 1000);
          return [Math.round(t * 1000), num(x.s ?? x.state)];
        });
      }
      return out;
    },
    async statistics(ids, startMs, endMs, period) {
      if (!ids.length) return {};
      const r = (await send({ type: 'recorder/statistics_during_period', start_time: iso(startMs), end_time: iso(endMs), statistic_ids: ids, period, types: ['change'] })) as Record<string, { start: number; change?: number | null }[]>;
      const out: Record<string, { start: number; change: number | null }[]> = {};
      for (const [id, rows] of Object.entries(r ?? {})) out[id] = rows.map((x) => ({ start: x.start, change: num(x.change) }));
      return out;
    },
    async cameraSnapshot(entityId) {
      const conn = opts.getConn();
      if (!conn?.apiKey) throw new Error('ha_unset');
      const res = await doFetch(`${httpBase()}/api/camera_proxy/${encodeURIComponent(entityId)}`, { headers: { Authorization: `Bearer ${conn.apiKey}` }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`ha_http_${res.status}`);
      return { contentType: res.headers.get('content-type') ?? 'image/jpeg', body: Buffer.from(await res.arrayBuffer()) };
    },
    async cameraStream(entityId, signal) {
      const conn = opts.getConn();
      if (!conn?.apiKey) throw new Error('ha_unset');
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const connectTimer = setTimeout(() => ac.abort(), 15_000);
      try {
        const res = await doFetch(`${httpBase()}/api/camera_proxy_stream/${encodeURIComponent(entityId)}`, {
          headers: { Authorization: `Bearer ${conn.apiKey}` },
          signal: ac.signal,
        });
        clearTimeout(connectTimer);
        if (!res.ok || !res.body) throw new Error(`ha_http_${res.status}`);
        const stream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
        stream.once('close', () => {
          signal.removeEventListener('abort', onAbort);
          ac.abort();
        });
        return {
          contentType: res.headers.get('content-type') ?? 'multipart/x-mixed-replace; boundary=frame',
          stream,
        };
      } catch (err) {
        clearTimeout(connectTimer);
        signal.removeEventListener('abort', onAbort);
        throw err;
      }
    },
    async energyPrefs(): Promise<HaEnergyPrefs> {
      return (await send({ type: 'energy/get_prefs' })) ?? {};
    },
    start() {
      if (running) return;
      running = true;
      connect();
    },
    restart() {
      teardown();
      backoff = minBackoff;
      snap = emptySnapshot();
      setStatus('unset');
      if (!running) return;
      connect();
    },
    stop() {
      running = false;
      teardown();
    },
  };
}
