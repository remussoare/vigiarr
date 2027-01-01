import type { WebSocket } from 'ws';
import type { Role } from '@vigiarr/shared';
import { filterCasaStateForUser, type PermissionSubject } from '../auth/permissions.js';
import type { CasaState } from '../casa/catalog.js';

/** 'family' = everyone who is not an admin (to publish a sanitized version). */
export type Audience = 'all' | 'admin' | 'family';

interface Client {
  ws: WebSocket;
  role: Role;
  user?: PermissionSubject;
  topics: Set<string>;
}

export interface Hub {
  publish(topic: string, payload: unknown, audience?: Audience): void;
  add(ws: WebSocket, role: Role, user?: PermissionSubject): Client;
  remove(c: Client): void;
  size(): number;
  /** Is anyone subscribed to this topic (with that role, if given)? Avoids computing publications nobody will see. */
  hasSubscribers(topic: string, role?: Role): boolean;
}

function isCasaStatePayload(payload: unknown): payload is CasaState {
  return Boolean(payload && typeof payload === 'object' && 'devices' in payload && 'floors' in payload && 'quick' in payload);
}

/** Topics that later plans will use: docker.containers, glances.now, media.queue, alerts.new */
export function createHub(): Hub {
  const clients = new Set<Client>();
  return {
    publish(topic, payload, audience = 'all') {
      const isCasaState = topic === 'casa.state' && isCasaStatePayload(payload);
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
        sharedMsg ??= JSON.stringify({ type: 'event', topic, payload });
        c.ws.send(sharedMsg);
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
