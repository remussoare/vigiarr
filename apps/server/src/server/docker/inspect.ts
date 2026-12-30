import type { ContainerInspect } from './port.js';

const SECRET_KEY = /PASS|PWD|SECRET|TOKEN|KEY|AUTH|CREDENTIAL|PRIVATE|COOKIE|SESSION|SALT|SIGNATURE|WEBHOOK|TOPIC|SEED|HASH|CERT|DSN/i;
// optional user; the password extends up to the last @ (it may contain an unencoded @).
const URL_CREDS = /(\w+:\/\/[^:/@\s]*:)(\S*)(@)/g;
export const MASK = '••••';

/** Hides the value if the key looks like a secret, or the password if the value carries credentials in a URL. */
export function maskValue(key: string, value: string): string {
  if (value && SECRET_KEY.test(key)) return MASK;
  return value.replace(URL_CREDS, `$1${MASK}$3`);
}

export function maskEnv(env: string[]): { key: string; value: string; masked: boolean }[] {
  return env.map((e) => {
    const i = e.indexOf('=');
    const key = i < 0 ? e : e.slice(0, i);
    const value = i < 0 ? '' : e.slice(i + 1);
    const masked = maskValue(key, value);
    return { key, value: masked, masked: masked !== value };
  });
}

export interface ContainerSheet {
  name: string;
  image: string;
  imageId: string;
  created: string;
  restartPolicy: string | null;
  ports: { container: string; host: string }[];
  mounts: { source: string; target: string; type: string; readOnly: boolean }[];
  networks: string[];
  env: { key: string; value: string; masked: boolean }[];
  labels: Record<string, string>;
}

export function containerSheet(ins: ContainerInspect): ContainerSheet {
  const labels = Object.fromEntries(Object.entries(ins.Config.Labels ?? {}).map(([k, v]) => [k, maskValue(k, v)]));
  return {
    name: ins.Name.replace(/^\//, ''),
    image: ins.Config.Image,
    imageId: ins.Image,
    created: ins.Created,
    restartPolicy: ins.HostConfig.RestartPolicy?.Name ?? null,
    ports: Object.entries(ins.HostConfig.PortBindings ?? {}).flatMap(([c, hs]) => (hs ?? []).map((h) => ({ container: c, host: `${h.HostIp || '0.0.0.0'}:${h.HostPort}` }))),
    mounts: (ins.Mounts ?? []).map((m) => ({ source: m.Name ?? m.Source, target: m.Destination, type: m.Type, readOnly: !m.RW })),
    networks: Object.keys(ins.NetworkSettings.Networks ?? {}),
    env: maskEnv(ins.Config.Env ?? []),
    labels,
  };
}
