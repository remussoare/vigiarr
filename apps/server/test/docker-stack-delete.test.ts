import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeApp } from './helpers.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { deleteStack, dockerUsage, ConfirmMismatchError } from '../src/server/docker/cleanup.js';
import { createUser } from '../src/users/repo.js';
import { ADMIN_PASS } from './auth-helpers.js';

describe('deleteStack & dockerUsage volumes', () => {
  it('removes all containers of a stack, its named volumes, and its data folder permanently', async () => {
    const stacksDir = join(tmpdir(), `vigiarr-stack-del-${Date.now()}`);
    const projDir = join(stacksDir, 'poolflow');
    mkdirSync(projDir, { recursive: true });
    writeFileSync(join(projDir, 'compose.yaml'), 'services:\n  web:\n    image: nginx\n');

    try {
      const docker = new FakeDocker([
        {
          id: 'p1p1p1p1p1p1',
          name: 'poolflow-backend-1',
          image: 'node:22',
          labels: { 'com.docker.compose.project': 'poolflow' },
          inspect: {
            Mounts: [{ Type: 'volume', Name: 'poolflow_data', Source: '/var/lib/docker/volumes/poolflow_data/_data', Destination: '/data', RW: true }],
          },
        },
        {
          id: 'p2p2p2p2p2p2',
          name: 'poolflow-web-1',
          image: 'nginx:latest',
          labels: { 'com.docker.compose.project': 'poolflow' },
        },
        {
          id: 'o1o1o1o1o1o1',
          name: 'other-app',
          image: 'alpine:latest',
        },
      ]);
      await docker.createVolume('poolflow_data');

      const { deps } = await makeApp({ docker });
      const user = await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
      const stackDeps = { ...deps, docker, config: { ...deps.config, stacksDir } };

      await expect(deleteStack(stackDeps, user, 'poolflow', { confirm: 'wrong' })).rejects.toThrow(ConfirmMismatchError);

      const res = await deleteStack(stackDeps, user, 'poolflow', {
        confirm: 'poolflow',
        deleteVolumes: true,
        deleteDataFolder: true,
      });

      expect(res.ok).toBe(true);
      expect(res.removedContainers).toBe(2);
      expect(res.removedVolumes).toContain('poolflow_data');
      expect(res.deletedFolder).toMatch(/\/poolflow$/);
      expect(existsSync(projDir)).toBe(false);

      const remaining = await docker.listContainers();
      expect(remaining.map((c) => c.Names[0])).toEqual(['/other-app']);
      const vols = await docker.listVolumes();
      expect(vols.some((v) => v.Name === 'poolflow_data')).toBe(false);
    } finally {
      rmSync(stacksDir, { recursive: true, force: true });
    }
  });

  it('includes volumes returned by listVolumes even when df() omits them and reports owning containers', async () => {
    const docker = new FakeDocker([
      {
        id: 'pg1pg1pg1pg1',
        name: 'poolflow-db-1',
        image: 'postgres:16',
        inspect: {
          Mounts: [{ Type: 'volume', Name: 'poolflow_pgdata', Source: '/var/lib/docker/volumes/poolflow_pgdata/_data', Destination: '/var/lib/postgresql/data', RW: true }],
        },
      },
    ]);
    await docker.createVolume('poolflow_pgdata');
    docker.df = async () => ({ Images: [], Volumes: [], BuildCache: [] });

    const { deps } = await makeApp({ docker });
    const usage = await dockerUsage({ ...deps, docker });
    const vol = usage.volumes.find((v) => v.name === 'poolflow_pgdata');
    expect(vol).toBeDefined();
    expect(vol?.inUse).toBe(true);
    expect(vol?.containers).toEqual(['poolflow-db-1']);
  });
});
