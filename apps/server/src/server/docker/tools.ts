import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OneShotSpec } from './port.js';

export class InvalidDeviceError extends Error {}
export const DEVICE_RE = /^(sd[a-z]{1,2}|nvme\d+n\d+)$/;
export const MD_RE = /^md\d+$/;
const LABELS = { 'vigiarr.task': 'true' };
/** Common hardening: no network, no capabilities except the essential ones, read-only file system. */
const HARDEN = { NetworkMode: 'none', CapDrop: ['ALL'], ReadonlyRootfs: true, SecurityOpt: ['no-new-privileges'] };

function disk(device: string) {
  if (!DEVICE_RE.test(device)) throw new InvalidDeviceError(device);
  return {
    ...HARDEN,
    // NVMe drives need SYS_ADMIN for the admin commands (log and self-test).
    CapAdd: device.startsWith('nvme') ? ['SYS_RAWIO', 'SYS_ADMIN'] : ['SYS_RAWIO'],
    Devices: [{ PathOnHost: `/dev/${device}`, PathInContainer: `/dev/${device}`, CgroupPermissions: 'rw' }],
  };
}

/**
 * Tasks use Vigiarr's own image (which ships smartmontools): a single image to trust.
 * They run as root inside the temporary container (the image runs as "node").
 * They replace the image entrypoint: Vigiarr's creates /data and drops to "node", and the command would not get to run.
 */
export function smartReadSpec(image: string, device: string): OneShotSpec {
  // -n standby: if the disk is asleep it is not woken up (smartctl exits with bit 1).
  return { Image: image, User: '0', Entrypoint: ['smartctl', '-j', '-a', '-n', 'standby', `/dev/${device}`], Cmd: [], Labels: LABELS, HostConfig: disk(device) };
}

export function smartTestSpec(image: string, device: string, type: 'short' | 'long'): OneShotSpec {
  return { Image: image, User: '0', Entrypoint: ['smartctl', '-j', '-t', type, `/dev/${device}`], Cmd: [], Labels: LABELS, HostConfig: disk(device) };
}

/** Writing to sync_action requires CAP_SYS_ADMIN (checked by the kernel). */
export function raidCheckSpec(image: string, md: string): OneShotSpec {
  if (!MD_RE.test(md)) throw new InvalidDeviceError(md);
  return { Image: image, User: '0', Entrypoint: ['sh', '-c', 'echo check > /md/sync_action'], Cmd: [], Labels: LABELS, HostConfig: { ...HARDEN, CapAdd: ['SYS_ADMIN'], Binds: [`/sys/block/${md}/md:/md:rw`] } };
}

export function listDisks(hostSys: string): string[] {
  try {
    return readdirSync(join(hostSys, 'block')).filter((d) => DEVICE_RE.test(d)).sort();
  } catch {
    return [];
  }
}

/** Model, size and type (HDD/SSD) of a disk, read from the host's /sys/block. */
export function readBlockInfo(hostSys: string, device: string): { model: string | null; sizeBytes: number | null; rotational: boolean | null } {
  const read = (f: string) => {
    try {
      return readFileSync(join(hostSys, 'block', device, f), 'utf8').trim();
    } catch {
      return null;
    }
  };
  const sectors = Number(read('size'));
  const rot = read('queue/rotational');
  return { model: read('device/model') || null, sizeBytes: Number.isFinite(sectors) && sectors > 0 ? sectors * 512 : null, rotational: rot === null ? null : rot === '1' };
}
