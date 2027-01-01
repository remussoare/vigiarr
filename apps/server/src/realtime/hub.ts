import type { WebSocket } from 'ws';
import type { AlertsSummary, Role } from '@vigiarr/shared';
import { filterAlertsForUser, filterCasaStateForUser, type PermissionSubject } from '../auth/permissions.js';
import type { CasaState } from '../casa/catalog.js';

/** 'family' = everyone who is not an admin (to publish a sanitized version). */
export type Audience = 'all' | 'admin' | 'family';

interface Client {
  ws: WebSocket;
  role: Role;
  user?: PermissionSubject;
  topics: Set<string>;
}

export interface PublishContext {
  casaDevices?: Record<string, { kind: string; zone?: string | null }>;
}

export interface Hub {
  publish(topic: string, payload: unknown, audience?: Audience, ctx?: PublishContext): void;
  publishForClient?(
    topic: string,
    buildPayload: (client: { role: Role; user?: PermissionSubject }) => unknown,
    audience?: Audience,
  ): void;
  add(ws: WebSocket, role: Role, user?: PermissionSubject): Client;
  remove(c: Client): void;
  size(): number;
  /** Is anyone subscribed to this topic (with that role, if given)? Avoids computing publications nobody will see. */
  hasSubscribers(topic: string, role?: Role): boolean;
}

function isCasaStatePayload(payload: unknown): payload is CasaState {
  return Boolean(payload && typeof payload === 'object' && 'devices' in payload && 'floors' in payload && 'quick' in payload);
}

function isAlertsSummaryPayload(payload: unknown): payload is AlertsSummary {
  return Boolean(payload && typeof payload === 'object' && 'alerts' in payload && Array.isArray((payload as AlertsSummary).alerts));
}

/** Topics that later plans will use: docker.containers, glances.now, media.queue, alerts.new */
export function createHub(): Hub {
  const clients = new Set<Client>();
  return {
    publish(topic, payload, audience = 'all', ctx) {
      const isCasaState = topic === 'casa.state' && isCasaStatePayload(payload);
      const isAlerts = topic === 'alerts' && isAlertsSummaryPayload(payload);
      let sharedMsg: string | undefined;
      for (const c of clients) {
        if (!c.topics.has(topic)) continue;
        if (audience === 'admin' && c.role !== 'admin') continue;
        if (audience === 'family' && c.role === 'admin') continue;
        if (c.ws.readyState !== c.ws.OPEN) continue;
        if (isCasaState && c.user && c.user.role !== 'admin') {
          const filtered = filterCasaStateForUser(payload, c.user);
          if (filtered !== payload) {
            c.ws.send(JSON.stringify({ type: 'event', topic, payload: filtered }));
            continue;
          }
        }
        if (isAlerts && c.role !== 'admin') {
          const filtered = filterAlertsForUser(payload, c.user ?? { role: c.role }, ctx?.casaDevices);
          c.ws.send(JSON.stringify({ type: 'event', topic, payload: filtered }));
          continue;
        }
        sharedMsg ??= JSON.stringify({ type: 'event', topic, payload });
        c.ws.send(sharedMsg);
      }
    },
    publishForClient(topic, buildPayload, audience = 'all') {
      for (const c of clients) {
        if (!c.topics.has(topic)) continue;
        if (audience === 'admin' && c.role !== 'admin') continue;
        if (audience === 'family' && c.role === 'admin') continue;
        if (c.ws.readyState !== c.ws.OPEN) continue;
        const payload = buildPayload({ role: c.role, user: c.user });
        c.ws.send(JSON.stringify({ type: 'event', topic, payload }));
      }
    },
    add(ws, role, user) {
      const c: Client = { ws, role, user, topics: new Set() };
      clients.add(c);
      return c;
    },
    remove(c) {
      clients.delete(c);
    },
    size: () => clients.size,
    hasSubscribers: (topic, role) => [...clients].some((c) => c.topics.has(topic) && (!role || c.role === role)),
  };
}
