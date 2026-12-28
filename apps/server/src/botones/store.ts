import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, inArray, lte, ne, sql } from 'drizzle-orm';
import type { ButtonDo, NotificationButton } from '@vigiarr/shared';
import type { Db } from '../db/index.js';
import { notificationButtons } from '../db/schema.js';

export type ButtonRow = typeof notificationButtons.$inferSelect;
export type ButtonChannel = ButtonRow['channel'];
export const DEFAULT_TTL_MINUTES = 10;

export interface Link { label: string; url: string }

/** Message data needed to edit or repeat it after a press. */
export interface ButtonMeta {
  /** Message text as it was sent (Telegram: HTML already escaped). */
  text: string;
  hasPhoto?: boolean;
  title?: string;
  /** What was already done with the previous buttons of the same message. */
  log: string[];
  /** Alert photo (file key) and data to repeat the ntfy notification. */
  /** Link buttons of the same message (they do not expire or count as a press). */
  links?: Link[];
  ntfy?: { priority?: number; tags?: string[]; icon?: string; markdown?: boolean };
}

const meta = (r: ButtonRow): ButtonMeta => (r.meta as ButtonMeta | null) ?? { text: '', log: [] };
export const metaOf = meta;
export const actionOf = (r: ButtonRow) => r.action as ButtonDo;
export const thenOf = (r: ButtonRow) => (r.then as NotificationButton['then'] | null) ?? undefined;

export const newButtonId = () => randomBytes(12).toString('base64url');

/** Signature of a button for the ntfy link: only whoever received the notification knows it. */
export function buttonToken(key: Buffer, id: string): string {
  return createHmac('sha256', key).update(`boton:${id}`).digest('base64url');
}
export function validToken(key: Buffer, id: string, token: unknown): boolean {
  if (typeof token !== 'string') return false;
  const a = Buffer.from(buttonToken(key, id));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface GroupBase {
  ruleId: string;
  ruleName: string;
  channel: ButtonChannel;
  chatId?: string | null;
  topic?: string | null;
  alertId?: string | null;
  meta: ButtonMeta;
  ttlMinutes: number;
}

/** Registers a message's buttons (one group for all, `groupId`); this way they survive a restart. */
export function registerGroup(db: Db, now: number, base: GroupBase, buttons: Array<Pick<NotificationButton, 'label' | 'do' | 'then'>>): ButtonRow[] {
  const groupId = newButtonId();
  const rows = buttons.map((b) => ({
    id: newButtonId(),
    groupId,
    ruleId: base.ruleId,
    ruleName: base.ruleName,
    channel: base.channel,
    chatId: base.chatId ?? null,
    topic: base.topic ?? null,
    alertId: base.alertId ?? null,
    label: b.label,
    action: b.do,
    then: b.then ?? null,
    ttlMinutes: base.ttlMinutes,
    meta: base.meta,
    state: 'pending' as const,
    createdAt: now,
    expiresAt: now + base.ttlMinutes * 60_000,
  }));
  if (rows.length) db.insert(notificationButtons).values(rows).run();
  return db.select().from(notificationButtons).where(eq(notificationButtons.groupId, groupId)).orderBy(sql`rowid`).all();
}

export const getButton = (db: Db, id: string): ButtonRow | undefined => db.select().from(notificationButtons).where(eq(notificationButtons.id, id)).get();
export const groupOf = (db: Db, groupId: string): ButtonRow[] => db.select().from(notificationButtons).where(eq(notificationButtons.groupId, groupId)).all();
export const setMessage = (db: Db, groupId: string, messageId: number | null) => db.update(notificationButtons).set({ messageId }).where(eq(notificationButtons.groupId, groupId)).run();
/** Sending failed: the buttons reached nobody. */
export const cancelGroup = (db: Db, groupId: string) => db.update(notificationButtons).set({ state: 'cancelled', cleaned: 1 }).where(eq(notificationButtons.groupId, groupId)).run();
export const markCleaned = (db: Db, groupId: string) => db.update(notificationButtons).set({ cleaned: 1 }).where(eq(notificationButtons.groupId, groupId)).run();

/** Buttons of the group that can still be pressed. */
export const liveOf = (rows: ButtonRow[], now: number) => rows.filter((r) => (r.state === 'pending' || r.state === 'failed') && r.expiresAt > now);

/**
 * Pressing is single use: the UPDATE only changes a pending button (or one that failed and is being retried), not expired,
 * and only if no other button of its message has already been pressed. If two press at once, only one changes 1 row.
 */
export function claim(db: Db, id: string, by: string, now: number): boolean {
  const t = notificationButtons;
  const r = db
    .update(t)
    .set({ state: 'done', pressedBy: by, pressedAt: now })
    .where(
      and(
        eq(t.id, id),
        inArray(t.state, ['pending', 'failed']),
        gt(t.expiresAt, now),
        sql`not exists (select 1 from notification_buttons b2 where b2.group_id = ${t.groupId} and b2.id <> ${t.id} and b2.state = 'done')`,
      ),
    )
    .run();
  return r.changes === 1;
}

/** The action failed: the button stays available to retry. */
export function releaseFailed(db: Db, id: string, reason: string): void {
  db.update(notificationButtons).set({ state: 'failed', result: reason, pressedBy: null, pressedAt: null }).where(eq(notificationButtons.id, id)).run();
}

/** The action succeeded: it is done and the message's other buttons are disabled. */
export function finishDone(db: Db, row: ButtonRow, line: string, log: string[]): void {
  db.update(notificationButtons).set({ result: line, meta: { ...meta(row), log } }).where(eq(notificationButtons.id, row.id)).run();
  db.update(notificationButtons)
    .set({ state: 'cancelled' })
    .where(and(eq(notificationButtons.groupId, row.groupId), ne(notificationButtons.id, row.id), inArray(notificationButtons.state, ['pending', 'failed'])))
    .run();
}

/** Marks expired buttons as expired and returns the messages (groups) left without buttons because of it. */
export function expireDue(db: Db, now: number): ButtonRow[][] {
  const t = notificationButtons;
  const due = db.select().from(t).where(and(inArray(t.state, ['pending', 'failed']), lte(t.expiresAt, now))).all();
  if (!due.length) return [];
  db.update(t).set({ state: 'expired' }).where(and(inArray(t.state, ['pending', 'failed']), lte(t.expiresAt, now))).run();
  const groups = [...new Set(due.map((r) => r.groupId))];
  return groups.map((g) => groupOf(db, g)).filter((rows) => rows.some((r) => r.cleaned === 0) && !liveOf(rows, now).length);
}

/** Is any Telegram button left to press? (meanwhile Vigiarr listens to the bot). */
export function hasLiveTelegram(db: Db, now: number): boolean {
  const t = notificationButtons;
  return !!db.select({ id: t.id }).from(t).where(and(eq(t.channel, 'telegram'), inArray(t.state, ['pending', 'failed']), gt(t.expiresAt, now))).limit(1).get();
}

/** Buttons of the given alerts (to render them in Alerts and in the bell): per alert, its rows from newest to oldest. */
export function rowsForAlerts(db: Db, alertIds: string[]): Map<string, ButtonRow[]> {
  const out = new Map<string, ButtonRow[]>();
  if (!alertIds.length) return out;
  const rows = db.select().from(notificationButtons).where(and(eq(notificationButtons.channel, 'alert'), inArray(notificationButtons.alertId, alertIds))).orderBy(sql`rowid desc`).all();
  for (const r of rows) (out.get(r.alertId!) ?? out.set(r.alertId!, []).get(r.alertId!)!).push(r);
  return out;
}

/** Buttons older than a week: removed. */
export function pruneButtons(db: Db, now: number): void {
  db.delete(notificationButtons).where(lte(notificationButtons.expiresAt, now - 7 * 86_400_000)).run();
}
