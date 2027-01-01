import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { resolveAuth } from '../auth/guards.js';
import { SESSION_COOKIE } from '../auth/sessions.js';
import type { Hub } from '../realtime/hub.js';
import type { DockerPort } from '../server/docker/port.js';
import { findContainer, isInternal, nameOf } from '../server/docker/actions.js';
import { createLogParser, redactLogLine } from '../server/docker/logs.js';
import { getMeta } from '../server/docker/meta.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { makeIsHome } from '../net/home.js';
import { logAudit } from '../audit/log.js';
import WebSocket from 'ws';
import { getOnvifCamera } from '../casa/onvif-store.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { canAccessModule, isCameraAllowed, type PermissionSubject } from '../auth/permissions.js';

function canSubscribeTopic(user: PermissionSubject | undefined, topic: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (topic === 'casa' || topic.startsWith('casa.')) return canAccessModule(user, 'casa');
  if (topic === 'docker' || topic.startsWith('docker.')) return canAccessModule(user, 'docker');
  if (topic === 'glances' || topic.startsWith('glances.') || topic === 'server' || topic.startsWith('server.')) {
    return canAccessModule(user, 'servidor');
  }
  if (topic === 'media' || topic.startsWith('media.')) return canAccessModule(user, 'multimedia');
  return true;
}

const Msg = z.object({ type: z.enum(['subscribe', 'unsubscribe']), topics: z.array(z.string().max(64)).max(32) });
const PING_MS = 30_000;
const ExecMsg = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), data: z.string().max(65_536) }),
  z.object({ type: z.literal('resize'), cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }),
]);
/** bash if available; otherwise sh. */
const SHELL = ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'];

export async function wsRoutes(app: FastifyInstance, deps: AppDeps & { hub: Hub; docker?: DockerPort }) {
  const clock = deps.clock ?? Date.now;
  const publicOrigin = deps.config.publicUrl ? new URL(deps.config.publicUrl).origin : undefined;

  /** Before accepting a connection: valid session and same origin (prevents cross-site WebSocket hijacking). */
  async function guard(req: FastifyRequest, reply: FastifyReply) {
    const origin = req.headers.origin;
    if (origin && ![`http://${req.headers.host}`, `https://${req.headers.host}`, publicOrigin].includes(origin)) {
      return reply.code(403).send({ error: 'csrf' });
    }
    const r = resolveAuth(deps.db, req.cookies[SESSION_COOKIE], clock);
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    req.user = r.user;
  }

  const isHome = makeIsHome(deps.config);
  /** Terminal: administrator only and only from home (LAN or Tailscale), like the initial setup. */
  async function adminAtHome(req: FastifyRequest, reply: FastifyReply) {
    await guard(req, reply);
    if (reply.sent) return;
    if (req.user!.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    if (!isHome(req)) return reply.code(403).send({ error: 'terminal_requires_lan' });
  }

  app.get('/ws/exec/:name', { websocket: true, preValidation: adminAtHome }, async (socket, req) => {
    const token = req.cookies[SESSION_COOKIE];
    const { name } = req.params as { name: string };
    const send = (m: unknown) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(m));
    let session: Awaited<ReturnType<NonNullable<typeof deps.docker>['exec']>> | undefined;
    let closed = false;
    const timer = setInterval(() => {
      if (!resolveAuth(deps.db, token, clock).ok) return socket.close(4401, 'session_revoked');
      socket.ping();
    }, PING_MS);
    socket.on('close', () => {
      closed = true;
      clearInterval(timer);
      session?.stream.destroy();
    });
    // Messages are listened to from the start; anything arriving before the session opens is discarded.
    socket.on('message', (raw) => {
      let data: unknown;
      try {
        data = JSON.parse(String(raw));
      } catch {
        return;
      }
      const m = ExecMsg.safeParse(data);
      if (!m.success || !session) return;
      if (m.data.type === 'input') session.stream.write(m.data.data);
      else void session.resize(m.data.cols, m.data.rows).catch(() => undefined);
    });
    try {
      const { raw } = await findContainer(deps.docker!, name);
      session = await deps.docker!.exec(raw.Id, { cmd: SHELL, tty: true });
    } catch {
      return socket.close(4404, 'not_found');
    }
    if (closed) return session.stream.destroy();
    logAudit(deps.db, { userId: req.user!.id, action: 'container.terminal', target: `container:${name}` }, clock);
    session.stream.on('data', (c: Buffer) => send({ type: 'output', data: c.toString('utf8') }));
    session.stream.on('end', () => socket.close(1000, 'ended'));
    session.stream.on('error', () => socket.readyState === socket.OPEN && socket.close(1011, 'stream_error'));
    send({ type: 'ready' });
  });

  const WS_MAX_PER_USER = 24;
  const WS_MAX_TOPICS = 32;
  const WS_MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
  const TOPIC_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
  const activeWsByUser = new Map<number, number>();
  let lastMediaBroadcastAt = 0;

  const acquireWsSlot = (socket: WebSocket, userId: number): boolean => {
    const cur = activeWsByUser.get(userId) ?? 0;
    if (cur >= WS_MAX_PER_USER) {
      socket.close(4429, 'too_many_connections');
      return false;
    }
    activeWsByUser.set(userId, cur + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const next = (activeWsByUser.get(userId) ?? 1) - 1;
      if (next <= 0) activeWsByUser.delete(userId);
      else activeWsByUser.set(userId, next);
    };
    socket.once('close', release);
    socket.once('error', release);
    return true;
  };

  /** Docker logs WebSocket: valid session + docker module permission. */
  async function guardDockerLogs(req: FastifyRequest, reply: FastifyReply) {
    await guard(req, reply);
    if (reply.sent) return;
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
  }

  /** Camera stream WebSocket: valid session + casa module + allowed camera. */
  async function guardCamera(req: FastifyRequest, reply: FastifyReply) {
    await guard(req, reply);
    if (reply.sent) return;
    const { id } = req.params as { id: string };
    if (!canAccessModule(req.user, 'casa') || !isCameraAllowed(req.user, id)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
  }

  // Live logs of a container (family with docker access and admin).
  app.get('/ws/logs/:name', { websocket: true, preValidation: guardDockerLogs }, async (socket, req) => {
    if (!acquireWsSlot(socket, req.user!.id)) return;
    const token = req.cookies[SESSION_COOKIE];
    const { name } = req.params as { name: string };
    let stream: (NodeJS.ReadableStream & { destroy?: () => void }) | undefined;
    let closed = false;
    const timer = setInterval(() => {
      if (!resolveAuth(deps.db, token, clock).ok) return socket.close(4401, 'session_revoked');
      socket.ping();
    }, PING_MS);
    // Hooked up before waiting for Docker: if the client leaves in the meantime, the stream is closed anyway.
    socket.on('close', () => {
      closed = true;
      clearInterval(timer);
      stream?.destroy?.();
    });
    try {
      const { raw } = await findContainer(deps.docker!, name);
      if (
        req.user?.role !== 'admin' &&
        (isInternal(raw) || raw.Labels?.['vigiarr.hide'] === 'true' || getMeta(deps.db).get(nameOf(raw))?.status === 'hidden')
      ) {
        return socket.close(4403, 'forbidden');
      }
      stream = (await deps.docker!.logs(raw.Id, { tail: 0, follow: true, since: Math.floor(clock() / 1000) })) as typeof stream;
    } catch {
      return socket.close(4404, 'not_found');
    }
    if (closed || socket.readyState !== socket.OPEN) return stream!.destroy?.();
    const isAdmin = req.user?.role === 'admin';
    const parser = createLogParser((line) => {
      if (socket.readyState === socket.OPEN && socket.bufferedAmount < WS_MAX_BUFFERED_BYTES) {
        socket.send(JSON.stringify({ type: 'line', line: isAdmin ? line : redactLogLine(line) }));
      }
    });
    stream!.on('data', (c: Buffer) => parser.push(c));
    stream!.on('end', () => socket.close(1000, 'ended'));
    stream!.on('close', () => socket.readyState === socket.OPEN && socket.close(1000, 'ended'));
    stream!.on('error', () => socket.readyState === socket.OPEN && socket.close(1011, 'stream_error'));
  });

  app.get(
    '/ws',
    {
      websocket: true,
      // Before accepting the connection: valid session and same origin (prevents cross-site WebSocket hijacking).
      preValidation: guard,
    },
    (socket, req) => {
      if (!acquireWsSlot(socket, req.user!.id)) return;
      const token = req.cookies[SESSION_COOKIE];
      const client = deps.hub.add(socket, req.user!.role, req.user);
      socket.on('message', (raw) => {
        let data: unknown;
        try {
          data = JSON.parse(String(raw));
        } catch {
          return;
        }
        const m = Msg.safeParse(data);
        if (!m.success) return;
        for (const t of m.data.topics) {
          if (!TOPIC_RE.test(t)) continue;
          if (m.data.type === 'subscribe') {
            if (canSubscribeTopic(req.user, t) && client.topics.size < WS_MAX_TOPICS) client.topics.add(t);
          } else {
            client.topics.delete(t);
          }
        }
        if (m.data.type === 'subscribe' && m.data.topics.includes('media.queue') && canAccessModule(req.user, 'multimedia')) {
          const now = clock();
          if (now - lastMediaBroadcastAt >= 2000) {
            lastMediaBroadcastAt = now;
            void deps.mediaWatcher?.broadcastNow();
          }
        }
      });
      // Periodic ping; if the session has been closed in the meantime, the connection is dropped.
      const timer = setInterval(() => {
        if (!resolveAuth(deps.db, token, clock).ok) return socket.close(4401, 'session_revoked');
        socket.ping();
      }, PING_MS);
      socket.on('close', () => {
        clearInterval(timer);
        deps.hub.remove(client);
      });
    },
  );

  // Low-latency MSE WebSocket proxy for native ONVIF cameras (browser <-> local go2rtc).
  app.get(
    '/ws/camera/:id',
    {
      websocket: true,
      preValidation: guardCamera,
    },
    (socket, req) => {
      if (!acquireWsSlot(socket, req.user!.id)) return;
      const { id } = req.params as { id: string };
      const q = req.query as { sub?: string };
      if (!id.startsWith('onvif:') || !deps.go2rtc) {
        socket.close(1008, 'not_found');
        return;
      }
      const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
      if (!cam || !cam.enabled || !cam.rtspMain) {
        socket.close(1008, 'not_found');
        return;
      }
      const useSub = q.sub === '1' && Boolean(cam.rtspSub);
      const streamName = go2rtcStreamName(id, useSub);
      let upstream: WebSocket | null = null;
      const pending: Array<{ data: string | WebSocket.RawData; isBinary: boolean }> = [];

      socket.on('message', (data, isBinary) => {
        const payload = isBinary ? data : data.toString('utf8');
        if (upstream && upstream.readyState === WebSocket.OPEN) {
          upstream.send(payload, { binary: isBinary });
        } else if (pending.length < 16) {
          pending.push({ data: payload, isBinary });
        }
      });

      const token = req.cookies[SESSION_COOKIE];
      const heartbeat = setInterval(() => {
        if (!resolveAuth(deps.db, token, clock).ok) {
          socket.close(4401, 'session_revoked');
          return;
        }
        if (socket.readyState === WebSocket.OPEN) socket.ping();
      }, PING_MS);
      heartbeat.unref?.();

      const closeAll = () => {
        clearInterval(heartbeat);
        if (upstream && upstream.readyState !== WebSocket.CLOSED) {
          try {
            upstream.close();
          } catch {
            /* ignore */
          }
        }
        upstream = null;
      };
      socket.on('close', closeAll);
      socket.on('error', closeAll);

      void (async () => {
        try {
          await deps.go2rtc!.ensureCameraSynced(cam);
          if (socket.readyState !== WebSocket.OPEN) return;
          const ws = new WebSocket(deps.go2rtc!.wsUrl(streamName));
          upstream = ws;
          ws.on('open', () => {
            for (const item of pending.splice(0)) {
              ws.send(item.data, { binary: item.isBinary });
            }
          });
          ws.on('message', (data, isBinary) => {
            if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < WS_MAX_BUFFERED_BYTES) {
              socket.send(isBinary ? data : data.toString('utf8'), { binary: isBinary });
            }
          });
          ws.on('close', () => {
            if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'upstream_closed');
          });
          ws.on('error', () => {
            if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'upstream_error');
          });
        } catch {
          if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'sync_failed');
        }
      })();
    },
  );
}
