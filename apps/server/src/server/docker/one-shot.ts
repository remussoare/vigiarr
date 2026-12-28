import type { OneShotSpec } from './port.js';

/** The minimum a one-shot container needs; the real adapter implements it with dockerode. */
export interface OneShotHandle {
  start(): Promise<void>;
  wait(): Promise<{ StatusCode: number }>;
  output(): Promise<string>;
  remove(): Promise<void>;
}
export interface OneShotApi {
  hasImage(ref: string): Promise<boolean>;
  pull(ref: string): Promise<void>;
  create(spec: OneShotSpec): Promise<OneShotHandle>;
}

/**
 * Creates, starts, waits, collects the output and deletes. If time runs out while the image is being pulled
 * or the container is being created, the work continues in the background: the container that ends up
 * being created is deleted anyway (before, it stayed stopped forever).
 */
export async function runOneShotWith(api: OneShotApi, spec: OneShotSpec, timeoutMs: number): Promise<{ exitCode: number; output: string }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error('timeout')), timeoutMs);
  });
  let abandoned = false;
  let creating: Promise<OneShotHandle> | undefined;
  const work = (async () => {
    if (!(await api.hasImage(spec.Image))) await api.pull(spec.Image);
    if (abandoned) throw new Error('abandonado');
    creating = api.create(spec);
    const c = await creating;
    await c.start();
    const res = await c.wait();
    return { exitCode: res.StatusCode, output: await c.output() };
  })();
  work.catch(() => undefined);
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    abandoned = true;
    // If time ran out with creation half-done, wait for it to finish so the created container can be deleted.
    const c = await creating?.catch(() => undefined);
    await c?.remove().catch(() => undefined);
  }
}
