import type { WebSocket } from 'ws';
import type { Role } from '@vigiarr/shared';

/** 'family' = everyone who is not an admin (to publish a sanitized version). */
export type Audience = 'all' | 'admin' | 'family';

interface Client {
  ws: WebSocket;
  role: Role;
  topics: Set<string>;
}

export interface Hub {
  publish(topic: string, payload: unknown, audience?: Audience): void;
  add(ws: WebSocket, role: Role): Client;
  remove(c: Client): void;
  size(): number;
  /** Is anyone subscribed to this topic (with that role, if given)? Avoids computing publications nobody will see. */
  hasSubscribers(topic: string, role?: Role): boolean;
}

/** Topics that later plans will use: docker.containers, glances.now, media.queue, alerts.new */
export function createHub(): Hub {
  const clients = new Set<Client>();
  return {
    publish(topic, payload, audience = 'all') {
      const msg = JSON.stringify({ type: 'event', topic, payload });
      for (const c of clients) {
        if (!c.topics.has(topic)) continue;
        if (audience === 'admin' && c.role !== 'admin') continue;
        if (audience === 'family' && c.role === 'admin') continue;
        if (c.ws.readyState === c.ws.OPEN) c.ws.send(msg);
      }
    },
    add(ws, role) {
      const c: Client = { ws, role, topics: new Set() };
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
