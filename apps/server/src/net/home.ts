import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import { isPrivateIp } from './ip.js';

function toList(entries: string[]): BlockList {
  const bl = new BlockList();
  for (const e of entries) {
    const [addr, len] = e.split('/');
    const type = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    if (!isIP(addr)) continue;
    if (len) bl.addSubnet(addr, Number(len), type);
    else bl.addAddress(addr, type);
  }
  return bl;
}

const check = (bl: BlockList, ip: string) => {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  try {
    return isIP(v4) === 4 ? bl.check(v4, 'ipv4') : isIP(ip) === 6 ? bl.check(ip, 'ipv6') : false;
  } catch {
    return false;
  }
};

const FORWARD_HEADERS = ['x-forwarded-for', 'cf-connecting-ip', 'cf-ray', 'forwarded', 'x-real-ip'];

/**
 * Does the request come from home (LAN, Tailscale or configured networks)?
 * Fails closed: if it carries forwarding headers but does not come from a trusted proxy,
 * it is treated as an internet request (e.g. cloudflared without VIGIARR_TRUSTED_PROXIES).
 */
export function makeIsHome(config: Pick<Config, 'trustedProxies' | 'lanCidrs' | 'notHome'>) {
  const trusted = toList(config.trustedProxies);
  const extra = toList(config.lanCidrs);
  const notHome = toList(config.notHome ?? []);
  const norm = (ip: string) => (ip.startsWith('::ffff:') ? ip.slice(7) : ip);
  return (req: FastifyRequest): boolean => {
    const peer = req.socket?.remoteAddress ?? req.raw.socket?.remoteAddress ?? '';
    // Without a known IP (e.g. simulated requests) it is not home: fails closed.
    if (!peer || !req.ip) return false;
    const forwarded = FORWARD_HEADERS.some((h) => req.headers[h] !== undefined);
    const peerTrusted = check(trusted, peer);
    if (forwarded && !peerTrusted) return false;
    // From the proxy but without the client IP (e.g. Cloudflare stripping headers): it is internet.
    if (peerTrusted && norm(req.ip) === norm(peer)) return false;
    if (check(notHome, req.ip)) return false;
    return isPrivateIp(req.ip) || check(extra, req.ip);
  };
}

/** Checks whether the direct TCP peer of the request belongs to `trustedProxies`. */
export function makeIsTrustedProxyPeer(trustedProxies: string[]) {
  const trusted = toList(trustedProxies);
  return (req: FastifyRequest): boolean => {
    if (!trustedProxies.length) return false;
    const peer = req.socket?.remoteAddress ?? req.raw.socket?.remoteAddress ?? '';
    if (!peer) return false;
    return check(trusted, peer);
  };
}

/** Acceptable host for the initial setup: an IP, localhost or the host of the public URL (prevents DNS rebinding). */
export function isAllowedSetupHost(hostHeader: string | undefined, publicUrl?: string): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (isIP(host) || host === 'localhost') return true;
  return publicUrl ? new URL(publicUrl).hostname === host : false;
}

/**
 * Gateways of the container's networks (x.x.x.1 of each IPv4 subnet).
 * Traffic coming in through docker-proxy (e.g. IPv6 clients hitting a published port) arrives with that IP.
 */
export function bridgeGateways(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      const net = ip.map((o, i) => o & mask[i]);
      net[3] += 1;
      out.push(net.join('.'));
    }
  }
  return out;
}
