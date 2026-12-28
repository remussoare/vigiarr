import { describe, it, expect } from 'vitest';
import { runOneShotWith, type OneShotApi, type OneShotHandle } from '../src/server/docker/one-shot.js';

const spec = { Image: 'tools', Cmd: ['x'], Labels: { 'vigiarr.task': 'true' }, HostConfig: {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeApi(opts: { pullMs?: number; createMs?: number; waitMs?: number; hasImage?: boolean }) {
  const log = { created: 0, removed: 0, pulled: 0 };
  const api: OneShotApi = {
    hasImage: async () => opts.hasImage ?? true,
    pull: async () => {
      log.pulled++;
      await sleep(opts.pullMs ?? 0);
    },
    create: async () => {
      await sleep(opts.createMs ?? 0);
      log.created++;
      const h: OneShotHandle = {
        start: async () => undefined,
        wait: async () => {
          await sleep(opts.waitMs ?? 0);
          return { StatusCode: 0 };
        },
        output: async () => 'hecho',
        remove: async () => void log.removed++,
      };
      return h;
    },
  };
  return { api, log };
}

describe('C6: single-use container', () => {
  it('normal path: returns the output and deletes the container', async () => {
    const { api, log } = fakeApi({});
    expect(await runOneShotWith(api, spec, 500)).toEqual({ exitCode: 0, output: 'hecho' });
    expect(log).toMatchObject({ created: 1, removed: 1 });
  });

  it('if time runs out with creation half-done, the container that ends up being created is deleted', async () => {
    const { api, log } = fakeApi({ createMs: 80 });
    await expect(runOneShotWith(api, spec, 20)).rejects.toThrow('timeout');
    expect(log).toMatchObject({ created: 1, removed: 1 });
  });

  it('if time runs out during the download, it never gets to create anything afterwards', async () => {
    const { api, log } = fakeApi({ hasImage: false, pullMs: 80 });
    await expect(runOneShotWith(api, spec, 20)).rejects.toThrow('timeout');
    await sleep(120);
    expect(log.created).toBe(0);
  });

  it('if time runs out waiting for the output, it deletes it', async () => {
    const { api, log } = fakeApi({ waitMs: 80 });
    await expect(runOneShotWith(api, spec, 20)).rejects.toThrow('timeout');
    expect(log).toMatchObject({ created: 1, removed: 1 });
  });
});
