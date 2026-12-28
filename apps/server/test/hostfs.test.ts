import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostFs } from '../src/server/glances/hostfs.js';

describe('server disk space (read by Vigiarr)', () => {
  it('lists the real filesystems, once per device and with its shortest mount', () => {
    const root = mkdtempSync(join(tmpdir(), 'hostroot-'));
    for (const d of ['proc/1', 'mnt/datos', 'srv/fotos', 'mnt/copias viejas', 'boot/efi']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(
      join(root, 'proc/1/mounts'),
      [
        '/dev/nvme0n1p2 / ext4 rw,relatime 0 0',
        'proc /proc proc rw 0 0',
        '/dev/nvme0n1p1 /boot/efi vfat rw 0 0',
        '/dev/md127 /srv/fotos ext4 rw 0 0',
        '/dev/md127 /mnt/datos ext4 rw 0 0',
        'overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0',
        '/dev/sdd1 /mnt/copias\\040viejas xfs rw 0 0',
        'tmpfs /run tmpfs rw 0 0',
      ].join('\n'),
    );
    const fs = readHostFs(root)!;
    expect(fs.map((f) => [f.mount, f.device])).toEqual([
      ['/', '/dev/nvme0n1p2'],
      ['/mnt/copias viejas', '/dev/sdd1'],
      ['/mnt/datos', '/dev/md127'],
    ]);
    for (const f of fs) {
      expect(f.totalBytes).toBeGreaterThan(0);
      expect(f.percent).toBeGreaterThanOrEqual(0);
      expect(f.percent).toBeLessThanOrEqual(100);
    }
  });
  it('without the server mount it returns null (Glances data is used)', () => {
    expect(readHostFs(join(tmpdir(), 'no-existe-xyz'))).toBeNull();
  });
});
