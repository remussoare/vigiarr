import { t } from '../../i18n/index.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { raidState } from '../../db/schema.js';

export type RaidStateName = 'correcto' | 'degradado' | 'reconstruyendo' | 'comprobando';
export interface RaidInfo {
  device: string;
  level: string;
  state: RaidStateName;
  progress: number | null;
  pattern: string;
  mismatchCount: number;
  members: { name: string; ok: boolean }[];
}
export interface RaidCheck {
  device: string;
  lastCheckAt: number | null;
  lastCheckResult: string | null;
  /** The last check finished with inconsistencies. */
  lastCheckFailed: boolean;
}

/** The result is stored as a code (`ok` or `mismatch:N`); old rows carry the text in Spanish. */
function decodeCheckResult(stored: string | null): { text: string | null; failed: boolean } {
  if (stored === null) return { text: null, failed: false };
  if (stored === 'ok' || stored === 'sin errores') return { text: t('server.raid.noErrors'), failed: false };
  const m = /^mismatch:(\d+)$/.exec(stored) ?? /^(\d+) incoherencias$/.exec(stored);
  if (m) return { text: t('server.raid.mismatches', { n: Number(m[1]) }), failed: true };
  return { text: stored, failed: true };
}

const readSys = (hostSys: string, md: string, f: string) => {
  try {
    return readFileSync(join(hostSys, 'block', md, 'md', f), 'utf8').trim();
  } catch {
    return null;
  }
};

/** Reads /proc/mdstat and /sys/block/mdX/md of the host (mounted read-only). */
export function readRaid(hostProc: string, hostSys: string): RaidInfo[] {
  const file = join(hostProc, 'mdstat');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const out: RaidInfo[] = [];
  const blocks = text.split(/\n(?=md\d+\s*:)/);
  for (const b of blocks) {
    const head = b.match(/^(md\d+)\s*:\s*(\w+)\s+(\w+)\s+(.*)$/m);
    if (!head) continue;
    const [, device, , level, rest] = head;
    const members = [...rest.matchAll(/(\S+?)\[(\d+)\](\([A-Z]\))?/g)]
      .map((m) => ({ name: m[1], idx: Number(m[2]), ok: !m[3] || m[3] === '(S)' }))
      .sort((a, b) => a.idx - b.idx)
      .map(({ name, ok }) => ({ name, ok }));
    const pattern = b.match(/\[[U_]+\]/)?.[0] ?? '';
    const prog = b.match(/(recovery|resync|check|repair|reshape)\s*=\s*([\d.]+)%/);
    const action = readSys(hostSys, device, 'sync_action') ?? (prog ? prog[1] : 'idle');
    const degraded = pattern.includes('_') || Number(readSys(hostSys, device, 'degraded') ?? 0) > 0;
    let state: RaidStateName = 'correcto';
    if (action === 'check' || action === 'repair') state = 'comprobando';
    else if (action === 'recover' || action === 'resync' || action === 'reshape') state = 'reconstruyendo';
    else if (degraded) state = 'degradado';
    out.push({
      device,
      level,
      state,
      progress: prog ? Number(prog[2]) : null,
      pattern,
      mismatchCount: Number(readSys(hostSys, device, 'mismatch_cnt') ?? 0),
      members,
    });
  }
  return out;
}

/** Stores when the last check finished (transition from "checking") and its result. */
export function trackRaidCheck(db: Db, info: RaidInfo[], now: number): RaidCheck[] {
  return info.map((r) => {
    const prev = db.select().from(raidState).where(eq(raidState.device, r.device)).get();
    let lastCheckAt = prev?.lastCheckAt ?? null;
    let lastCheckResult = prev?.lastCheckResult ?? null;
    if (prev?.lastState === 'comprobando' && r.state !== 'comprobando') {
      lastCheckAt = now;
      lastCheckResult = r.mismatchCount === 0 ? 'ok' : `mismatch:${r.mismatchCount}`;
    }
    db.insert(raidState)
      .values({ device: r.device, lastState: r.state, lastCheckAt, lastCheckResult })
      .onConflictDoUpdate({ target: raidState.device, set: { lastState: r.state, lastCheckAt, lastCheckResult } })
      .run();
    const d = decodeCheckResult(lastCheckResult);
    return { device: r.device, lastCheckAt, lastCheckResult: d.text, lastCheckFailed: d.failed };
  });
}
