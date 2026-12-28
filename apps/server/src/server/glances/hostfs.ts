import { existsSync, readFileSync, statfsSync } from 'node:fs';
import { join } from 'node:path';

export interface HostFs {
  mount: string;
  device: string;
  usedBytes: number;
  totalBytes: number;
  percent: number;
}

/** Disk file systems (not proc, tmpfs, Docker overlay…). */
const REAL = /^(ext[234]|xfs|btrfs|zfs|f2fs|exfat|ntfs3?|fuseblk|jfs|reiserfs|bcachefs)$/;
/** Folders that are of no interest: Docker's, snaps and boot ones. */
const SKIP = /^\/(var\/lib\/docker|snap|boot)(\/|$)/;
const unescape = (s: string) => s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));

/**
 * Space of all server disks, read by Vigiarr from the host file system mounted read-only
 * (`/:/host/root:ro`). Glances in a container only sees its own folders. Null if not mounted.
 */
export function readHostFs(hostRoot: string): HostFs[] | null {
  const file = join(hostRoot, 'proc/1/mounts');
  if (!existsSync(file)) return null;
  const seen = new Map<string, string>(); // // device → shortest mount
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [dev, rawMount, type] = line.split(' ');
    if (!dev || !rawMount || !REAL.test(type ?? '')) continue;
    const mount = unescape(rawMount);
    if (SKIP.test(mount)) continue;
    const cur = seen.get(dev);
    if (!cur || mount.length < cur.length || (mount.length === cur.length && mount < cur)) seen.set(dev, mount);
  }
  const out: HostFs[] = [];
  for (const [device, mount] of seen) {
    try {
      const s = statfsSync(join(hostRoot, mount));
      const total = s.blocks * s.bsize;
      const used = total - s.bfree * s.bsize;
      const avail = s.bavail * s.bsize;
      if (total <= 0) continue;
      out.push({ mount, device, usedBytes: used, totalBytes: total, percent: used + avail > 0 ? Math.round((used / (used + avail)) * 1000) / 10 : 0 });
    } catch {
      /* mount that cannot be read: skipped */
    }
  }
  return out.sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)));
}
