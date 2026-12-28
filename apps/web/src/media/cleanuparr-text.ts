import type { CleanuparrBreakdown } from '@vigiarr/shared';

/** "7 · contains blocked files" (the reasons already come in Spanish from the server). */
export function describeBreakdown(b: CleanuparrBreakdown): string {
  return b.items.map((i) => `${i.count} ${i.label}`).join(' · ');
}
