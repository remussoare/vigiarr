import { and, desc, eq, gte } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { maintenanceRuns } from '../../db/schema.js';
import type { SmartReading } from '../glances/smart.js';

export type RunTask = 'smart_short' | 'smart_long' | 'raid_check' | 'smart_read';
export type RunStatus = 'running' | 'passed' | 'failed' | 'aborted' | 'not_started' | 'unknown';
export type MaintenanceRun = typeof maintenanceRuns.$inferSelect;
export type SelfTest = 'running' | 'passed' | 'failed' | 'aborted' | 'unknown';

/** What smartctl -j says: normalized reading, state of the last self-test and whether it could not talk to the disk. */
export interface SmartctlResult {
  reading: SmartReading;
  selfTest: SelfTest;
  /** Bits 0–2 of the exit status: wrong command, the disk could not be opened (or is asleep) or the command failed. */
  deviceError: boolean;
  /** Power-on hours when the last self-test was done (to tell whether the result is from the test we launched). */
  lastTestHours: number | null;
  /** The disk is running a test right now. */
  inProgress: boolean;
}

// ATA: high nibble of self_test.status.value — 0 ok, 1 aborted, 2 interrupted, 3–8 failures, 15 in progress.
function ataStatus(value: number): SelfTest {
  const hi = value >> 4;
  if (hi === 15) return 'running';
  if (hi === 0) return 'passed';
  if (hi === 1 || hi === 2) return 'aborted';
  if (hi >= 3 && hi <= 8) return 'failed';
  return 'unknown';
}
// NVMe: self_test_result — 0 ok, 1–4 and 8–9 aborted, 5–7 failures.
function nvmeStatus(value: number): SelfTest {
  if (value === 0) return 'passed';
  if (value >= 5 && value <= 7) return 'failed';
  if (value <= 9) return 'aborted';
  return 'unknown';
}

export function parseSmartctl(device: string, output: string, exitCode = 0): SmartctlResult | null {
  let j: Record<string, any>;
  try {
    j = JSON.parse(output);
  } catch {
    return null;
  }
  const exit = typeof j.smartctl?.exit_status === 'number' ? j.smartctl.exit_status : exitCode;
  const attrs: { id: number; raw?: { value?: number } }[] = j.ata_smart_attributes?.table ?? [];
  const attr = (id: number) => attrs.find((a) => a.id === id)?.raw?.value ?? null;
  const nvme = j.nvme_smart_health_information_log;
  const reading: SmartReading = {
    device,
    model: j.model_name ?? null,
    passed: typeof j.smart_status?.passed === 'boolean' ? j.smart_status.passed : null,
    tempC: j.temperature?.current ?? nvme?.temperature ?? null,
    powerOnHours: j.power_on_time?.hours ?? nvme?.power_on_hours ?? null,
    reallocated: attr(5),
    pending: attr(197),
    uncorrectable: attr(198) ?? (nvme ? nvme.media_errors ?? null : null),
  };
  let selfTest: SelfTest = 'unknown';
  let lastTestHours: number | null = j.ata_smart_self_test_log?.standard?.table?.[0]?.lifetime_hours ?? null;
  const st = j.ata_smart_data?.self_test?.status;
  if (st && typeof st.value === 'number') {
    selfTest = typeof st.remaining_percent === 'number' ? 'running' : ataStatus(st.value);
  } else if (j.nvme_self_test_log) {
    const cur = j.nvme_self_test_log.current_self_test_operation?.value ?? 0;
    const last = j.nvme_self_test_log.table?.[0];
    lastTestHours = last?.power_on_hours ?? lastTestHours;
    selfTest = cur ? 'running' : typeof last?.self_test_result?.value === 'number' ? nvmeStatus(last.self_test_result.value) : 'unknown';
  }
  // Does the disk say it is running a test right now? (ATA: a % remains to be done; NVMe: operation in progress)
  const inProgress = selfTest === 'running';
  return { reading, selfTest, deviceError: (exit & 0b111) !== 0, lastTestHours, inProgress };
}

export function startRun(db: Db, task: RunTask, target: string, now: number, details?: unknown): number {
  return db.insert(maintenanceRuns).values({ task, target, startedAt: now, status: 'running', details: details ?? null }).returning({ id: maintenanceRuns.id }).get().id;
}
export function finishRun(db: Db, id: number, status: Exclude<RunStatus, 'running'>, now: number, details?: unknown) {
  db.update(maintenanceRuns).set({ status, finishedAt: now, details: details ?? null }).where(eq(maintenanceRuns.id, id)).run();
}
export function runningRuns(db: Db) {
  return db.select().from(maintenanceRuns).where(eq(maintenanceRuns.status, 'running')).all();
}
export function recentRuns(db: Db, limit = 20) {
  return db.select().from(maintenanceRuns).orderBy(desc(maintenanceRuns.startedAt), desc(maintenanceRuns.id)).limit(limit).all();
}
export function ranSince(db: Db, task: RunTask, target: string, since: number) {
  return !!db.select().from(maintenanceRuns).where(and(eq(maintenanceRuns.task, task), eq(maintenanceRuns.target, target), gte(maintenanceRuns.startedAt, since))).get();
}
