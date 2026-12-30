/**
 * Lightweight native MQTT 3.1.1 client built directly on `node:net` and `node:tls`
 * (zero external npm dependencies). Supports CONNECT, CONNACK, SUBSCRIBE, PUBLISH (QoS 0),
 * PINGREQ/PINGRESP, DISCONNECT, keepalive and exponential reconnect backoff.
 */
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type { ProbeResult } from '../connections/probes.js';
import { t } from '../i18n/index.js';

export type MqttStatus = 'connected' | 'connecting' | 'down' | 'unset';

export interface MqttParsedPacket {
  type: number;
  flags: number;
  payload: Buffer;
}

export interface MqttPublishMessage {
  topic: string;
  payload: string;
  rawPayload: Buffer;
}

/** Encodes MQTT Remaining Length (1..4 byte Variable Byte Integer). */
export function encodeRemainingLength(length: number): Buffer {
  const bytes: number[] = [];
  let x = length;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (x > 0);
  return Buffer.from(bytes);
}

/** Decodes MQTT Remaining Length starting at `offset`. Returns `null` if incomplete. */
export function decodeRemainingLength(buf: Buffer, offset: number): { length: number; bytesRead: number } | null {
  let multiplier = 1;
  let value = 0;
  let bytesRead = 0;
  while (offset + bytesRead < buf.length) {
    const encoded = buf[offset + bytesRead];
    bytesRead++;
    value += (encoded & 0x7f) * multiplier;
    if ((encoded & 0x80) === 0) {
      return { length: value, bytesRead };
    }
    multiplier *= 128;
    if (bytesRead >= 4) {
      throw new Error('mqtt_malformed_remaining_length');
    }
  }
  return null;
}

export function encodeUtf8(str: string): Buffer {
  const data = Buffer.from(str, 'utf8');
  const out = Buffer.allocUnsafe(2 + data.length);
  out.writeUInt16BE(data.length, 0);
  data.copy(out, 2);
  return out;
}

export function encodeConnect(opts: {
  clientId: string;
  keepaliveSec?: number;
  username?: string;
  password?: string;
}): Buffer {
  const keepalive = opts.keepaliveSec ?? 30;
  let flags = 0x02; // Clean Session
  const payloadParts: Buffer[] = [encodeUtf8(opts.clientId)];
  if (opts.username) {
    flags |= 0x80;
    payloadParts.push(encodeUtf8(opts.username));
    if (opts.password !== undefined) {
      flags |= 0x40;
      payloadParts.push(encodeUtf8(opts.password));
    }
  }
  const variableHeader = Buffer.concat([
    encodeUtf8('MQTT'),
    Buffer.from([0x04, flags, (keepalive >> 8) & 0xff, keepalive & 0xff]),
  ]);
  const body = Buffer.concat([variableHeader, ...payloadParts]);
  return Buffer.concat([Buffer.from([0x10]), encodeRemainingLength(body.length), body]);
}

export function encodeSubscribe(packetId: number, topics: string[]): Buffer {
  const parts: Buffer[] = [Buffer.from([(packetId >> 8) & 0xff, packetId & 0xff])];
  for (const topic of topics) {
    parts.push(encodeUtf8(topic), Buffer.from([0x00])); // QoS 0
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([0x82]), encodeRemainingLength(body.length), body]);
}

export function encodePublish(topic: string, payload: string | Buffer, retain = false): Buffer {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const body = Buffer.concat([encodeUtf8(topic), data]);
  const header = 0x30 | (retain ? 0x01 : 0x00);
  return Buffer.concat([Buffer.from([header]), encodeRemainingLength(body.length), body]);
}

export function encodePingreq(): Buffer {
  return Buffer.from([0xc0, 0x00]);
}

export function encodeDisconnect(): Buffer {
  return Buffer.from([0xe0, 0x00]);
}

/** Extracts all complete MQTT packets from `buf` and returns any trailing partial bytes. */
export function parseMqttPackets(buf: Buffer): { packets: MqttParsedPacket[]; rest: Buffer } {
  const packets: MqttParsedPacket[] = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const first = buf[offset];
    const type = (first >> 4) & 0x0f;
    const flags = first & 0x0f;
    const rem = decodeRemainingLength(buf, offset + 1);
    if (!rem) break;
    const totalLen = 1 + rem.bytesRead + rem.length;
    if (offset + totalLen > buf.length) break;
    const payloadStart = offset + 1 + rem.bytesRead;
    packets.push({
      type,
      flags,
      payload: buf.subarray(payloadStart, payloadStart + rem.length),
    });
    offset += totalLen;
  }
  return { packets, rest: offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0) };
}

/** Decodes a PUBLISH packet payload (QoS 0, 1 or 2) into topic + UTF-8 string payload. */
export function decodePublishPacket(pkt: MqttParsedPacket): MqttPublishMessage | null {
  if (pkt.payload.length < 2) return null;
  const topicLen = pkt.payload.readUInt16BE(0);
  if (2 + topicLen > pkt.payload.length) return null;
  const topic = pkt.payload.subarray(2, 2 + topicLen).toString('utf8');
  const qos = (pkt.flags >> 1) & 0x03;
  const dataOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
  if (dataOffset > pkt.payload.length) return null;
  const rawPayload = Buffer.from(pkt.payload.subarray(dataOffset));
  return { topic, payload: rawPayload.toString('utf8'), rawPayload };
}

export function parseMqttUrl(rawUrl: string): { host: string; port: number; tls: boolean } {
  const u = new URL(rawUrl);
  const proto = u.protocol.toLowerCase();
  if (proto !== 'mqtt:' && proto !== 'mqtts:') {
    throw new Error('invalid_mqtt_protocol');
  }
  const useTls = proto === 'mqtts:';
  const port = u.port ? Number(u.port) : useTls ? 8883 : 1883;
  if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('invalid_mqtt_url');
  }
  return { host: u.hostname, port, tls: useTls };
}

export function parseMqttCredentials(apiKey: string | null): { username?: string; password?: string } {
  const raw = apiKey?.trim();
  if (!raw) return {};
  const idx = raw.indexOf(':');
  if (idx < 0) return { username: raw, password: '' };
  return { username: raw.slice(0, idx), password: raw.slice(idx + 1) };
}

const CONNACK_ERRORS: Record<number, string> = {
  1: 'unacceptable protocol version',
  2: 'identifier rejected',
  3: 'server unavailable',
  4: 'bad username or password',
  5: 'not authorized',
};

/** Probes an MQTT 3.1.1 broker: connects, sends CONNECT and expects CONNACK return code 0x00 within timeout. */
export async function probeMqtt(url: string, apiKey: string | null, timeoutMs = 4000): Promise<ProbeResult> {
  let target: { host: string; port: number; tls: boolean };
  try {
    target = parseMqttUrl(url);
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
  const creds = parseMqttCredentials(apiKey);
  const clientId = `vigiarr-probe-${randomBytes(4).toString('hex')}`;

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let rx: Buffer = Buffer.alloc(0);
    let socket: net.Socket | tls.TLSSocket | null = null;
    const done = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        try {
          if (result.ok && !socket.destroyed) socket.write(encodeDisconnect());
        } catch {
          /* ignore */
        }
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
      resolve(result);
    };

    const timer = setTimeout(() => done({ ok: false, detail: 'timeout' }), Math.min(timeoutMs, 4000));
    timer.unref?.();

    const onConnect = () => {
      socket?.write(encodeConnect({ clientId, keepaliveSec: 15, ...creds }));
    };

    socket = target.tls
      ? tls.connect({ host: target.host, port: target.port, servername: target.host }, onConnect)
      : net.createConnection({ host: target.host, port: target.port }, onConnect);

    socket.on('data', (chunk: Buffer) => {
      rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;
      try {
        const { packets, rest } = parseMqttPackets(rx);
        rx = rest;
        for (const pkt of packets) {
          if (pkt.type === 2 && pkt.payload.length >= 2) {
            const rc = pkt.payload[1];
            if (rc === 0) {
              done({ ok: true, detail: 'MQTT 3.1.1 OK' });
            } else if (rc === 4 || rc === 5) {
              done({ ok: false, detail: t('connections.probe.badCredentials') });
            } else {
              done({ ok: false, detail: CONNACK_ERRORS[rc] ?? `CONNACK ${rc}` });
            }
            return;
          }
        }
      } catch (e) {
        done({ ok: false, detail: (e as Error).message });
      }
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      done({ ok: false, detail: err.code ?? err.message });
    });
    socket.on('close', () => {
      if (!settled) done({ ok: false, detail: 'connection closed' });
    });
  });
}

export interface MqttClientPort {
  status(): MqttStatus;
  start(): void;
  restart(): void;
  stop(): void;
  subscribe(topic: string): void;
  publish(topic: string, payload: string, retain?: boolean): Promise<void>;
  onMessage(cb: (topic: string, payload: string) => void): () => void;
  onStatus(cb: () => void): () => void;
}

export function createMqttClient(opts: {
  getConn: () => { url: string; apiKey: string | null } | undefined;
  topics?: string[];
  keepaliveSec?: number;
}): MqttClientPort {
  const defaultTopics = opts.topics ?? ['zigbee2mqtt/#', 'homeassistant/#'];
  const keepaliveSec = opts.keepaliveSec ?? 30;
  const subscribedTopics = new Set<string>(defaultTopics);
  const msgListeners = new Set<(topic: string, payload: string) => void>();
  const statusListeners = new Set<() => void>();

  let curStatus: MqttStatus = 'unset';
  let socket: net.Socket | tls.TLSSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let rx: Buffer = Buffer.alloc(0);
  let packetId = 1;
  let stopped = true;
  let backoffMs = 2000;
  let lastPongAt = 0;

  const setStatus = (next: MqttStatus) => {
    if (curStatus === next) return;
    curStatus = next;
    for (const cb of statusListeners) {
      try {
        cb();
      } catch {
        /* ignore */
      }
    }
  };

  const nextPacketId = () => {
    packetId = (packetId % 65535) + 1;
    return packetId;
  };

  const cleanupSocket = (sendDisc = false) => {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (socket) {
      const s = socket;
      socket = null;
      s.removeAllListeners();
      if (sendDisc && !s.destroyed) {
        try {
          s.write(encodeDisconnect());
        } catch {
          /* ignore */
        }
      }
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
    }
    rx = Buffer.alloc(0);
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 30_000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) connect();
    }, delay);
    reconnectTimer.unref?.();
  };

  const connect = () => {
    if (stopped) return;
    cleanupSocket(false);
    const conn = opts.getConn();
    if (!conn?.url?.trim()) {
      setStatus('unset');
      return;
    }
    let target: { host: string; port: number; tls: boolean };
    try {
      target = parseMqttUrl(conn.url.trim());
    } catch {
      setStatus('down');
      return;
    }
    const creds = parseMqttCredentials(conn.apiKey);
    const clientId = `vigiarr-${randomBytes(4).toString('hex')}`;
    setStatus('connecting');

    const onOpen = () => {
      if (!socket || stopped) return;
      socket.write(encodeConnect({ clientId, keepaliveSec, ...creds }));
    };

    const s = target.tls
      ? tls.connect({ host: target.host, port: target.port, servername: target.host }, onOpen)
      : net.createConnection({ host: target.host, port: target.port }, onOpen);
    socket = s;

    s.on('data', (chunk: Buffer) => {
      rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;
      let parsed: { packets: MqttParsedPacket[]; rest: Buffer };
      try {
        parsed = parseMqttPackets(rx);
      } catch {
        cleanupSocket(false);
        setStatus('down');
        scheduleReconnect();
        return;
      }
      rx = parsed.rest;

      for (const pkt of parsed.packets) {
        if (pkt.type === 2 && pkt.payload.length >= 2) {
          // CONNACK
          const rc = pkt.payload[1];
          if (rc === 0) {
            backoffMs = 2000;
            lastPongAt = Date.now();
            setStatus('connected');
            const topicsToSub = [...subscribedTopics];
            if (topicsToSub.length > 0 && socket && !socket.destroyed) {
              socket.write(encodeSubscribe(nextPacketId(), topicsToSub));
            }
            if (pingTimer) clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              if (!socket || socket.destroyed) return;
              if (Date.now() - lastPongAt > keepaliveSec * 2500) {
                cleanupSocket(false);
                setStatus('down');
                scheduleReconnect();
                return;
              }
              try {
                socket.write(encodePingreq());
              } catch {
                /* ignore */
              }
            }, keepaliveSec * 1000);
            pingTimer.unref?.();
          } else {
            cleanupSocket(false);
            setStatus('down');
            scheduleReconnect();
          }
        } else if (pkt.type === 3) {
          // PUBLISH
          const msg = decodePublishPacket(pkt);
          if (msg) {
            lastPongAt = Date.now();
            for (const cb of msgListeners) {
              try {
                cb(msg.topic, msg.payload);
              } catch {
                /* ignore */
              }
            }
          }
        } else if (pkt.type === 13 || pkt.type === 9) {
          // PINGRESP / SUBACK
          lastPongAt = Date.now();
        }
      }
    });

    s.on('error', () => {
      if (socket !== s) return;
      cleanupSocket(false);
      if (!stopped) {
        setStatus('down');
        scheduleReconnect();
      }
    });

    s.on('close', () => {
      if (socket !== s) return;
      cleanupSocket(false);
      if (!stopped) {
        setStatus('down');
        scheduleReconnect();
      }
    });
  };

  return {
    status: () => curStatus,
    start() {
      if (!stopped) return;
      stopped = false;
      backoffMs = 2000;
      connect();
    },
    restart() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      cleanupSocket(true);
      stopped = false;
      backoffMs = 2000;
      connect();
    },
    stop() {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      cleanupSocket(true);
      setStatus('unset');
    },
    subscribe(topic: string) {
      const clean = topic.trim();
      if (!clean || subscribedTopics.has(clean)) return;
      subscribedTopics.add(clean);
      if (curStatus === 'connected' && socket && !socket.destroyed) {
        try {
          socket.write(encodeSubscribe(nextPacketId(), [clean]));
        } catch {
          /* ignore */
        }
      }
    },
    async publish(topic: string, payload: string, retain = false) {
      if (curStatus !== 'connected' || !socket || socket.destroyed) {
        throw new Error('mqtt_not_connected');
      }
      await new Promise<void>((resolve, reject) => {
        socket!.write(encodePublish(topic, payload, retain), (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    onMessage(cb) {
      msgListeners.add(cb);
      return () => msgListeners.delete(cb);
    },
    onStatus(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
  };
}
