import { useEffect, useState } from 'react';

type Listener = (payload: unknown) => void;

/** A single WebSocket connection shared to /api/ws, with reconnection (1 s → 30 s) and per-topic subscription. */
let ws: WebSocket | null = null;
let retry = 1000;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Map<string, Set<Listener>>();

function url() {
  if (typeof window === 'undefined' || typeof location === 'undefined') return 'ws://localhost/api/ws';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/ws`;
}

function send(msg: unknown) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function connect() {
  if (ws || typeof WebSocket === 'undefined') return;
  const sock = new WebSocket(url());
  ws = sock;
  sock.onopen = () => {
    retry = 1000;
    if (listeners.size) send({ type: 'subscribe', topics: [...listeners.keys()] });
  };
  sock.onmessage = (e) => {
    let m: { type?: string; topic?: string; payload?: unknown };
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m.type === 'event' && m.topic) for (const l of listeners.get(m.topic) ?? []) l(m.payload);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    if (!listeners.size) return;
    timer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30_000);
  };
}

export function subscribe(topic: string, l: Listener): () => void {
  const isNew = !listeners.has(topic);
  if (isNew) listeners.set(topic, new Set());
  listeners.get(topic)!.add(l);
  if (!ws) connect();
  else if (isNew) send({ type: 'subscribe', topics: [topic] });
  return () => {
    const set = listeners.get(topic);
    set?.delete(l);
    if (set && !set.size) {
      listeners.delete(topic);
      send({ type: 'unsubscribe', topics: [topic] });
    }
  };
}

/** Latest value published on a topic (or the initial one). */
export function useLive<T>(topic: string, initial?: T): T | undefined {
  const [value, setValue] = useState<T | undefined>(initial);
  useEffect(() => setValue(initial), [initial]);
  useEffect(() => subscribe(topic, (p) => setValue(p as T)), [topic]);
  return value;
}

/** Tests only. */
export function resetLive() {
  if (timer) clearTimeout(timer);
  ws = null;
  retry = 1000;
  listeners.clear();
}
