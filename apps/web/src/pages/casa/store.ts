import { useSyncExternalStore } from 'react';
import type { Device } from './types';

/** Pending optimistic changes (painted over the server state until it confirms or fails). */
export type Patch = Partial<Pick<Device, 'state'>> & { attrs?: Partial<Device['attrs']> };
const patches = new Map<string, Patch>();
const patchTimers = new Map<string, ReturnType<typeof setTimeout>>();
let version = 0;
const subs = new Set<() => void>();
const emit = () => {
  version++;
  subs.forEach((f) => f());
};

export function setPatch(id: string, p: Patch, ttlMs = 10_000) {
  const oldTimer = patchTimers.get(id);
  if (oldTimer) clearTimeout(oldTimer);

  patches.set(id, p);
  const timer = setTimeout(() => {
    patchTimers.delete(id);
    clearPatch(id);
  }, ttlMs);
  timer.unref?.();
  patchTimers.set(id, timer);

  emit();
}
export function clearPatch(id: string) {
  const timer = patchTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    patchTimers.delete(id);
  }
  if (patches.delete(id)) emit();
}
export const getPatches = () => patches;

/** Clears all patches and their timers (for tests or reset). */
export function resetPatches() {
  for (const timer of patchTimers.values()) clearTimeout(timer);
  patchTimers.clear();
  patches.clear();
  emit();
}

/** Checks whether the real server state already matches what the patch expected. */
export function patchMatches(d: Device, p: Patch): boolean {
  if (p.state !== undefined && d.state !== p.state) return false;
  if (p.attrs) {
    for (const key of Object.keys(p.attrs) as (keyof Device['attrs'])[]) {
      const val = p.attrs[key];
      if (val !== undefined && d.attrs[key] !== val) return false;
    }
  }
  return true;
}
export function usePatchVersion() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => version,
  );
}

/** Brief notices ("Could not turn on Centro"). */
export interface Toast { id: number; text: string }
let toasts: Toast[] = [];
let tid = 0;
const tsubs = new Set<() => void>();
export function pushToast(text: string, ms = 4500) {
  const t = { id: ++tid, text };
  toasts = [...toasts, t];
  tsubs.forEach((f) => f());
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    tsubs.forEach((f) => f());
  }, ms);
}
export function useToasts() {
  return useSyncExternalStore(
    (f) => {
      tsubs.add(f);
      return () => tsubs.delete(f);
    },
    () => toasts,
  );
}
