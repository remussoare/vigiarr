import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buildAuthenticatedRtsp, type OnvifCameraSecret } from './onvif-store.js';

export interface Go2RtcPort {
  start(): void;
  stop(): void;
  isAvailable(): Promise<boolean>;
  syncCamera(cam: OnvifCameraSecret): Promise<void>;
  ensureCameraSynced(cam: OnvifCameraSecret): Promise<void>;
  removeCamera(id: string): Promise<void>;
  syncAll(cams: OnvifCameraSecret[]): Promise<void>;
  registerStream(streamName: string, src: string): Promise<void>;
  wsUrl(streamName: string): string;
  fetchFrame(streamName: string): Promise<{ contentType: string; body: Buffer }>;
  openStream(
    streamName: string,
    format: 'mp4' | 'mjpeg',
    signal: AbortSignal,
  ): Promise<{ contentType: string; stream: NodeJS.ReadableStream }>;
}

/** Converts an internal camera id like `onvif:a1b2c3d4` into a safe go2rtc stream name. */
export function go2rtcStreamName(id: string, sub = false): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return sub ? `${safe}_sub` : safe;
}

export function createGo2RtcManager(opts: {
  dataDir: string;
  externalUrl?: string;
  binaryPath?: string;
  fetchImpl?: typeof fetch;
}): Go2RtcPort {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = (opts.externalUrl?.trim() || 'http://127.0.0.1:1984').replace(/\/+$/, '');
  const manageProcess = !opts.externalUrl?.trim();
  const binCandidates = [opts.binaryPath, '/usr/local/bin/go2rtc', '/usr/bin/go2rtc'].filter(
    (p): p is string => Boolean(p),
  );

  let child: ChildProcess | null = null;
  let running = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  const syncedStreams = new Map<string, string>();
  const camSig = (cam: OnvifCameraSecret) =>
    `${cam.enabled ? 1 : 0}|${cam.rtspMain ?? ''}|${cam.rtspSub ?? ''}|${cam.username}|${cam.password}`;

  function findBinary(): string | null {
    for (const p of binCandidates) {
      if (existsSync(p)) return p;
    }
    return null;
  }

  function spawnChild() {
    if (!running || !manageProcess || child) return;
    const bin = findBinary();
    if (!bin) return;
    try {
      mkdirSync(opts.dataDir, { recursive: true });
      const cfgPath = join(opts.dataDir, 'go2rtc.yaml');
      if (!existsSync(cfgPath)) {
        writeFileSync(
          cfgPath,
          ['api:', '  listen: 127.0.0.1:1984', 'rtsp:', '  listen: ""', 'log:', '  level: warn', ''].join('\n'),
          'utf8',
        );
      }
      child = spawn(bin, ['-config', cfgPath], {
        stdio: 'ignore',
        detached: false,
      });
      child.on('exit', () => {
        child = null;
        syncedStreams.clear();
        if (running) {
          restartTimer = setTimeout(() => spawnChild(), 5000);
          restartTimer.unref?.();
        }
      });
      child.on('error', () => {
        child = null;
      });
    } catch {
      child = null;
    }
  }

  async function waitReady(maxMs = 3000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      if (await isAvailable()) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }

  async function isAvailable(): Promise<boolean> {
    try {
      const res = await fetchImpl(`${baseUrl}/api`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  function assertSafeStreamSrc(src: string): void {
    let u: URL;
    try {
      u = new URL(src);
    } catch {
      throw new Error('invalid_stream_src');
    }
    if (u.protocol !== 'rtsp:' && u.protocol !== 'rtsps:') {
      throw new Error('invalid_stream_protocol');
    }
  }

  async function putStream(name: string, src: string): Promise<void> {
    assertSafeStreamSrc(src);
    const url = `${baseUrl}/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(src)}`;
    await fetchImpl(url, { method: 'PUT', signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  }

  async function deleteStream(name: string): Promise<void> {
    const url = `${baseUrl}/api/streams?src=${encodeURIComponent(name)}`;
    await fetchImpl(url, { method: 'DELETE', signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  }

  return {
    start() {
      if (running) return;
      running = true;
      spawnChild();
    },
    stop() {
      running = false;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (child) {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
        child = null;
      }
    },
    isAvailable,
    async syncCamera(cam) {
      if (!cam.enabled || !cam.rtspMain) {
        await this.removeCamera(cam.id);
        return;
      }
      if (!(await isAvailable())) {
        if (!(await waitReady(2000))) return;
      }
      const mainSrc = buildAuthenticatedRtsp(cam.rtspMain, cam.username, cam.password);
      await putStream(go2rtcStreamName(cam.id, false), mainSrc);
      if (cam.rtspSub) {
        const subSrc = buildAuthenticatedRtsp(cam.rtspSub, cam.username, cam.password);
        await putStream(go2rtcStreamName(cam.id, true), subSrc);
      }
      syncedStreams.set(cam.id, camSig(cam));
    },
    async ensureCameraSynced(cam) {
      if (syncedStreams.get(cam.id) === camSig(cam)) return;
      await this.syncCamera(cam);
    },
    async removeCamera(id) {
      syncedStreams.delete(id);
      if (!(await isAvailable())) return;
      await deleteStream(go2rtcStreamName(id, false));
      await deleteStream(go2rtcStreamName(id, true));
    },
    async registerStream(streamName, src) {
      if (!(await isAvailable())) {
        if (!(await waitReady(2000))) throw new Error('go2rtc_unavailable');
      }
      await putStream(streamName, src);
    },
    wsUrl(streamName) {
      const wsBase = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
      return `${wsBase}/api/ws?src=${encodeURIComponent(streamName)}`;
    },
    async syncAll(cams) {
      if (cams.length === 0) return;
      if (!(await waitReady(4000))) return;
      for (const cam of cams) {
        await this.syncCamera(cam);
      }
    },
    async fetchFrame(streamName) {
      const res = await fetchImpl(`${baseUrl}/api/frame.jpeg?src=${encodeURIComponent(streamName)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`go2rtc_frame_${res.status}`);
      return {
        contentType: res.headers.get('content-type') ?? 'image/jpeg',
        body: Buffer.from(await res.arrayBuffer()),
      };
    },
    async openStream(streamName, format, signal) {
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const connectTimer = setTimeout(() => ac.abort(), 15_000);
      const path = format === 'mp4' ? `/api/stream.mp4?src=${encodeURIComponent(streamName)}` : `/api/stream.mjpeg?src=${encodeURIComponent(streamName)}`;
      try {
        const res = await fetchImpl(`${baseUrl}${path}`, { signal: ac.signal });
        clearTimeout(connectTimer);
        if (!res.ok || !res.body) throw new Error(`go2rtc_stream_${res.status}`);
        const stream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
        stream.once('close', () => {
          signal.removeEventListener('abort', onAbort);
          ac.abort();
        });
        return {
          contentType: res.headers.get('content-type') ?? (format === 'mp4' ? 'video/mp4' : 'multipart/x-mixed-replace; boundary=frame'),
          stream,
        };
      } catch (err) {
        clearTimeout(connectTimer);
        signal.removeEventListener('abort', onAbort);
        throw err;
      }
    },
  };
}
