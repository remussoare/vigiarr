import { BlockList, isIPv4 } from 'node:net';

const priv = new BlockList();
priv.addSubnet('10.0.0.0', 8);
priv.addSubnet('172.16.0.0', 12);
priv.addSubnet('192.168.0.0', 16);
priv.addSubnet('127.0.0.0', 8);
priv.addSubnet('100.64.0.0', 10); // Tailscale (CGNAT)
priv.addSubnet('169.254.0.0', 16);
priv.addAddress('::1', 'ipv6');
priv.addSubnet('fc00::', 7, 'ipv6');
priv.addSubnet('fe80::', 10, 'ipv6');

/** Is the IP a home one (LAN, loopback or Tailscale)? */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  try {
    return isIPv4(v4) ? priv.check(v4, 'ipv4') : priv.check(ip, 'ipv6');
  } catch {
    return false;
  }
}
