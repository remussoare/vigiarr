import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import type { WolDevice } from '@vigiarr/shared';
import type { Db } from '../../db/index.js';
import { getSettings, saveSettings } from '../../settings/store.js';

export const MAC_RE = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;

/** Validates and normalizes a MAC address to uppercase colon-separated form (AA:BB:CC:DD:EE:FF). */
export function normalizeMac(mac: string): string {
  const clean = mac.trim();
  if (!MAC_RE.test(clean)) {
    throw new Error('invalid_mac');
  }
  return clean.replace(/-/g, ':').toUpperCase();
}

/**
 * Builds the 102-byte Wake-on-LAN Magic Packet:
 * 6 bytes of 0xFF followed by 16 repetitions of the 6-byte target MAC address.
 */
export function buildMagicPacket(mac: string): Buffer {
  const normalized = normalizeMac(mac);
  const macBytes = Buffer.from(
    normalized.split(':').map((hex) => parseInt(hex, 16)),
  );
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

/**
 * Sends a 102-byte UDP Wake-on-LAN Magic Packet using native `node:dgram`.
 */
export async function sendWakeOnLan(
  mac: string,
  broadcastIp = '255.255.255.255',
  port = 9,
): Promise<{ bytes: number; mac: string; broadcastIp: string; port: number }> {
  const normalized = normalizeMac(mac);
  const targetIp = broadcastIp.trim() || '255.255.255.255';
  const targetPort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 9;
  const packet = buildMagicPacket(normalized);

  await new Promise<void>((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      if (err) reject(err);
      else resolve();
    };
    socket.once('error', (err) => done(err));
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        /* some environments restrict broadcast on loopback; continue */
      }
      socket.send(packet, 0, packet.length, targetPort, targetIp, (err) => {
        done(err ?? undefined);
      });
    });
  });

  return { bytes: packet.length, mac: normalized, broadcastIp: targetIp, port: targetPort };
}

export function listWolDevices(db: Db): WolDevice[] {
  const raw = getSettings(db).wolDevices;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is WolDevice =>
      Boolean(d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.mac === 'string' && MAC_RE.test(d.mac)),
  );
}

export function getWolDevice(db: Db, id: string): WolDevice | undefined {
  return listWolDevices(db).find((d) => d.id === id);
}

export function upsertWolDevice(
  db: Db,
  input: {
    id?: string;
    name: string;
    mac: string;
    broadcastIp?: string;
    port?: number;
    hostToCheck?: string;
  },
): WolDevice {
  const normalizedMac = normalizeMac(input.mac);
  const name = input.name.trim();
  if (!name) throw new Error('invalid_name');
  const existing = listWolDevices(db);
  const id = input.id?.trim() || `wol_${randomUUID().slice(0, 8)}`;
  const device: WolDevice = {
    id,
    name,
    mac: normalizedMac,
    ...(input.broadcastIp?.trim() ? { broadcastIp: input.broadcastIp.trim() } : {}),
    ...(input.port && Number.isInteger(input.port) && input.port >= 1 && input.port <= 65535 ? { port: input.port } : {}),
    ...(input.hostToCheck?.trim() ? { hostToCheck: input.hostToCheck.trim() } : {}),
  };
  const idx = existing.findIndex((d) => d.id === id);
  const next = idx >= 0 ? existing.map((d, i) => (i === idx ? device : d)) : [...existing, device];
  saveSettings(db, { wolDevices: next });
  return device;
}

export function deleteWolDevice(db: Db, id: string): boolean {
  const existing = listWolDevices(db);
  const next = existing.filter((d) => d.id !== id);
  if (next.length === existing.length) return false;
  saveSettings(db, { wolDevices: next });
  return true;
}
