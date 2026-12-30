import { useEffect, useState } from 'react';

type Listener = (payload: unknown) => void;

/** A single WebSocket connection shared to /api/ws, with reconnection (1 s → 30 s) and per-topic subscription. */
let ws: WebSocket | null = null;
let retry = 1000;
let timer: ReturnType<typeof setTimeout> | undefined;
let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
let everConnected = false;
let reconnecting = false;
const listeners = new Map<string, Set<Listener>>();
const reconnectListeners = new Set<(v: boolean) => void>();

function setReconnecting(next: boolean) {
  if (reconnecting === next) return;
  reconnecting = next;
  for (const l of reconnectListeners) l(next);
}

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
    everConnected = true;
    if (disconnectTimer) {
      clearTimeout(disconnectTimer);
      disconnectTimer = undefined;
    }
    setReconnecting(false);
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
    if (!listeners.size) {
      if (disconnectTimer) {
        clearTimeout(disconnectTimer);
        disconnectTimer = undefined;
      }
      setReconnecting(false);
      return;
    }
    if (everConnected && !reconnecting && !disconnectTimer) {
      disconnectTimer = setTimeout(() => {
        disconnectTimer = undefined;
        if (!ws && listeners.size) setReconnecting(true);
      }, 3000);
    }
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

/** True only after >3 s disconnected following a previously established WebSocket session. */
export function useLiveReconnecting(): boolean {
  const [state, setState] = useState(reconnecting);
  useEffect(() => {
    setState(reconnecting);
    reconnectListeners.add(setState);
    return () => {
      reconnectListeners.delete(setState);
    };
  }, []);
  return state;
}

/** Tests only. */
export function resetLive() {
  if (timer) clearTimeout(timer);
  if (disconnectTimer) clearTimeout(disconnectTimer);
  timer = undefined;
  disconnectTimer = undefined;
  ws = null;
  retry = 1000;
  everConnected = false;
  reconnecting = false;
  listeners.clear();
  reconnectListeners.clear();
}
