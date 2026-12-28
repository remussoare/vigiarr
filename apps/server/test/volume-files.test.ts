import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  browsableMountsOf,
  demuxDockerOutput,
  resolveInsideMount,
  VolumeFileError,
} from '../src/server/docker/volume-files.js';
import type { ContainerInspect, DockerPort } from '../src/server/docker/port.js';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';

function muxFrame(type: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const hdr = Buffer.alloc(8);
  hdr[0] = type;
  hdr.writeUInt32BE(payload.length, 4);
  return Buffer.concat([hdr, payload]);
}

describe('Container volume files', () => {
  it('resolveInsideMount blocks path traversal and null bytes', () => {
    expect(resolveInsideMount('/config', 'app/settings.yaml')).toEqual({
      absPath: '/config/app/settings.yaml',
      relPath: 'app/settings.yaml',
    });
    expect(resolveInsideMount('/config', '')).toEqual({ absPath: '/config', relPath: '' });
    expect(() => resolveInsideMount('/config', '../etc/passwd')).toThrow(VolumeFileError);
    expect(() => resolveInsideMount('/config', 'a/../../etc/shadow')).toThrow(VolumeFileError);
    expect(() => resolveInsideMount('/config', 'bad\0file')).toThrow(VolumeFileError);
  });

  it('demuxDockerOutput splits multiplexed stdout/stderr frames and passes plain buffers through', () => {
    const muxed = Buffer.concat([muxFrame(1, 'hello '), muxFrame(2, 'warn'), muxFrame(1, 'world')]);
    const res = demuxDockerOutput(muxed);
    expect(res.stdout.toString('utf8')).toBe('hello world');
    expect(res.stderr.toString('utf8')).toBe('warn');

    const plain = Buffer.from('plain output', 'utf8');
    expect(demuxDockerOutput(plain).stdout.toString('utf8')).toBe('plain output');
  });

  it('browsableMountsOf filters out .sock mounts and keeps readOnly flags', () => {
    const inspect = {
      Mounts: [
        { Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true },
        { Type: 'volume', Source: '/var/lib/docker/volumes/cfg/_data', Destination: '/config', RW: true, Name: 'cfg' },
        { Type: 'bind', Source: '/srv/certs', Destination: '/certs', RW: false },
      ],
    } as unknown as ContainerInspect;
    expect(browsableMountsOf(inspect)).toEqual([
      { target: '/certs', source: '/srv/certs', type: 'bind', readOnly: true, name: undefined },
      { target: '/config', source: '/var/lib/docker/volumes/cfg/_data', type: 'volume', readOnly: false, name: 'cfg' },
    ]);
  });

  it('admin routes list mounts, list/read/write files and block writes on read-only mounts', async () => {
    const files = new Map<string, Buffer>([
      ['/config/app.yaml', Buffer.from('port: 8080\n', 'utf8')],
      ['/config/bin.dat', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])],
    ]);

    const fakeDocker = {
      async ping() { return true; },
      async listContainers() {
        return [{ Id: 'c1', Names: ['/jellyfin'], Image: 'jellyfin:latest', ImageID: 'img1', State: 'running', Status: 'Up 1h', Labels: {}, Ports: [], Created: 0 }];
      },
      async inspectContainer() {
        return {
          Id: 'c1',
          Name: '/jellyfin',
          Image: 'jellyfin:latest',
          Created: '',
          RestartCount: 0,
          State: { Status: 'running', Running: true, Restarting: false, StartedAt: '', FinishedAt: '', ExitCode: 0, OOMKilled: false },
          Config: { Image: 'jellyfin:latest' },
          HostConfig: {},
          NetworkSettings: {},
          Mounts: [
            { Type: 'bind', Source: '/opt/jellyfin', Destination: '/config', RW: true },
            { Type: 'bind', Source: '/mnt/media', Destination: '/media', RW: false },
          ],
        } as ContainerInspect;
      },
      async exec(_id: string, opts: { cmd: string[]; tty: boolean }) {
        const stream = new PassThrough();
        const script = opts.cmd[2] ?? '';
        const targetPath = opts.cmd[4] ?? '';

        if (script.includes('cat > "$f"')) {
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('finish', () => {
            files.set(targetPath, Buffer.concat(chunks));
            stream.end();
          });
        } else if (script.includes('__NOT_FILE__')) {
          const buf = files.get(targetPath);
          setImmediate(() => {
            if (!buf) stream.end(muxFrame(2, '__NOT_FILE__\n'));
            else stream.end(muxFrame(1, `${buf.length}\n`));
          });
        } else if (script.includes('cat "$tgt"') || script.startsWith('cat "$1"')) {
          const buf = files.get(targetPath) ?? Buffer.alloc(0);
          setImmediate(() => stream.end(buf));
        } else if (script.includes('printf "%s\\t%s\\t%s\\n"')) {
          const lines = [...files.entries()]
            .filter(([p]) => p.startsWith(`${targetPath}/`))
            .map(([p, b]) => `F\t${b.length}\t${p.slice(targetPath.length + 1)}`);
          setImmediate(() => stream.end(muxFrame(1, `${lines.join('\n')}\n`)));
        } else {
          setImmediate(() => stream.end());
        }
        return { stream, resize: async () => undefined };
      },
    } as unknown as DockerPort;

    const { app, deps } = await makeApp({ docker: fakeDocker, deployPolling: false });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // 1. Mounts
    const mRes = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/jellyfin/files/mounts', headers: { cookie } });
    expect(mRes.statusCode).toBe(200);
    expect(mRes.json().mounts).toHaveLength(2);

    // 2. List
    const lRes = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/jellyfin/files/list?mount=/config', headers: { cookie } });
    expect(lRes.statusCode).toBe(200);
    expect(lRes.json().entries.map((e: any) => e.name)).toEqual(['app.yaml', 'bin.dat']);

    // 3. Read text & binary
    const rText = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/jellyfin/files/read?mount=/config&path=app.yaml', headers: { cookie } });
    expect(rText.statusCode).toBe(200);
    expect(rText.json()).toMatchObject({ content: 'port: 8080\n', binary: false, readOnly: false });

    const rBin = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/jellyfin/files/read?mount=/config&path=bin.dat', headers: { cookie } });
    expect(rBin.statusCode).toBe(200);
    expect(rBin.json()).toMatchObject({ binary: true, content: '' });

    // 4. Write to read-only mount -> 403
    const roWrite = await app.inject({
      method: 'PUT',
      url: '/api/admin/docker/containers/jellyfin/files/write',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ mount: '/media', path: 'test.txt', content: 'nope' }),
    });
    expect(roWrite.statusCode).toBe(403);
    expect(roWrite.json().error).toBe('read_only_mount');

    await app.close();
  });
});
