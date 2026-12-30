import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Config {
  secretKey: Buffer;
  dataDir: string;
  port: number;
  publicUrl?: string;
  /** IPs/CIDRs of trusted proxies (e.g. the cloudflared container). Empty = X-Forwarded-* is not trusted. */
  trustedProxies: string[];
  /** Extra networks that count as "home" (e.g. the LAN's global IPv6). */
  lanCidrs: string[];
  /** Addresses that never count as "home" (e.g. the Docker bridge gateway). */
  notHome?: string[];
  /** Two-factor authentication required for the admin (VIGIARR_ADMIN_TOTP, true by default). Disable only for testing. */
  adminTotp?: boolean;
  /** No Internet (VIGIARR_OFFLINE=1): icons are not downloaded and the dashboard-icons catalog is not queried. */
  offline?: boolean;
  /** Host paths mounted read-only for RAID. */
  hostProc?: string;
  hostSys?: string;
  /** Server filesystem mounted read-only (`/:/host/root:ro`) to read the space of all disks. */
  hostRoot?: string;
  /** Directory with the Docker projects (`/opt/stacks`): source of truth for compose/.env/Dockerfile. */
  stacksDir?: string;
  /** Optional SSO trusted header (VIGIARR_SSO_HEADER, e.g. Remote-User). Honored ONLY when trustedProxies is non-empty. */
  ssoHeader?: string;
}

/**
 * Master key: VIGIARR_SECRET_KEY if defined; otherwise the one in <dataDir>/secret.key,
 * which is generated (readable only by the owner) the first time.
 */
function resolveSecretKey(raw: string | undefined, dataDir: string): Buffer {
  if (raw) {
    const k = Buffer.from(raw, 'base64');
    if (k.length !== 32) throw new Error('VIGIARR_SECRET_KEY debe ser de 32 bytes en base64 (openssl rand -base64 32)');
    return k;
  }
  const file = join(dataDir, 'secret.key');
  if (existsSync(file)) {
    const k = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
    if (k.length !== 32) throw new Error(`${file} does not contain a valid key`);
    return k;
  }
  mkdirSync(dataDir, { recursive: true });
  const k = randomBytes(32);
  writeFileSync(file, `${k.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
  return k;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const dataDir = env.VIGIARR_DATA_DIR || '/data';
  const secretKey = resolveSecretKey(env.VIGIARR_SECRET_KEY, dataDir);
  const trustedProxies = (env.VIGIARR_TRUSTED_PROXIES ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const rawSsoHeader = env.VIGIARR_SSO_HEADER?.trim();
  let ssoHeader: string | undefined;
  if (rawSsoHeader) {
    if (trustedProxies.length > 0) {
      ssoHeader = rawSsoHeader.toLowerCase();
    } else {
      console.warn('[vigiarr] VIGIARR_SSO_HEADER is configured but VIGIARR_TRUSTED_PROXIES is empty; ignoring SSO header for security.');
    }
  }
  return {
    secretKey,
    dataDir,
    port: Number(env.PORT || 8080),
    publicUrl: env.VIGIARR_PUBLIC_URL || undefined,
    trustedProxies,
    hostProc: env.VIGIARR_HOST_PROC || '/host/proc',
    hostSys: env.VIGIARR_HOST_SYS || '/host/sys',
    hostRoot: env.VIGIARR_HOST_ROOT || '/host/root',
    adminTotp: !['false', '0', 'no'].includes((env.VIGIARR_ADMIN_TOTP ?? 'true').trim().toLowerCase()),
    offline: ['1', 'true', 'yes'].includes((env.VIGIARR_OFFLINE ?? '').trim().toLowerCase()),
    notHome: (env.VIGIARR_NOT_HOME ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    lanCidrs: (env.VIGIARR_LAN_CIDRS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    stacksDir: env.VIGIARR_STACKS_DIR || '/opt/stacks',
    ssoHeader,
  };
}
