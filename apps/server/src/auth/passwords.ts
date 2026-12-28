import { hash, verify } from '@node-rs/argon2';

export class BusyError extends Error {}

/** Limits concurrent jobs (argon2 uses CPU and ~19 MiB per computation). */
export function makeLimiter(max: number, queueMax: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) {
      if (queue.length >= queueMax) throw new BusyError('busy');
      await new Promise<void>((r) => queue.push(r));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

const limit = makeLimiter(4, 32);

export function hashPassword(p: string): Promise<string> {
  return limit(() => hash(p, { algorithm: 2 /* argon2id */ }));
}

export async function verifyPassword(h: string, p: string): Promise<boolean> {
  return limit(async () => {
    try {
      return await verify(h, p);
    } catch {
      return false;
    }
  });
}
