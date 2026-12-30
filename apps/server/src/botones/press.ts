import type { AlertItem, ButtonDo } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { resolveAction } from '../casa/actions.js';
import { setOnvifCamerasMotionAlerts } from '../casa/onvif-store.js';
import { casaState } from '../casa/service.js';
import { hhmmOf } from '../rules/labels.js';
import { runCasaAction } from '../rules/actions.js';
import { casaInput } from '../rules/support.js';
import { runAction as runDockerAction } from '../server/docker/actions.js';
import { startActivityRun } from '../server/activity/store.js';
import { actionOf, claim, finishDone, getButton, groupOf, liveOf, markCleaned, metaOf, registerGroup, releaseFailed, rowsForAlerts, setMessage, thenOf, type ButtonChannel, type ButtonRow } from './store.js';
import { photoUrlFor } from './photo.js';
import { doneLine, failLine } from './text.js';
import { t, type MessageKey } from '../i18n/index.js';

export interface Presser {
  /** Who pressed: Telegram name, "ntfy" or the session user. */
  name: string;
  channel: ButtonChannel;
  userId?: number | null;
}

export type PressOutcome =
  | { kind: 'done'; row: ButtonRow; line: string; next?: ButtonRow }
  | { kind: 'failed'; row: ButtonRow; line: string; reason: string }
  | { kind: 'already'; by: string; row: ButtonRow }
  | { kind: 'expired'; row: ButtonRow }
  | { kind: 'unknown' };

const nowOf = (deps: Pick<AppDeps, 'clock'>) => (deps.clock ?? Date.now)();

/** "Ya lo hizo Carlos" / "Ha caducado": what is said to whoever arrives late. */
export function outcomeText(o: PressOutcome): string {
  switch (o.kind) {
    case 'done': return o.line.replace(/^\S+\s/, '');
    case 'failed': return o.line.replace(/^\S+\s/, '');
    case 'already': return t('buttons.outcome.already', { by: o.by });
    case 'expired': return t('buttons.outcome.expired');
    default: return t('buttons.outcome.unavailable');
  }
}

/**
 * A button pressed, from any channel: single use (atomic in SQLite), performs the action through the same path
 * as the rules, records it in the audit log and in Activity, and prepares the next button if there is one.
 */
export async function pressButton(deps: AppDeps, id: string, who: Presser): Promise<PressOutcome> {
  const now = nowOf(deps);
  const row = getButton(deps.db, id);
  if (!row || row.channel !== who.channel) return { kind: 'unknown' };
  if (row.state === 'expired' || (row.state !== 'done' && row.state !== 'cancelled' && row.expiresAt <= now)) return { kind: 'expired', row };

  if (!claim(deps.db, id, who.name, now)) {
    const cur = getButton(deps.db, id)!;
    if (cur.state === 'expired' || (cur.state !== 'done' && cur.state !== 'cancelled' && cur.expiresAt <= now)) return { kind: 'expired', row: cur };
    const done = groupOf(deps.db, cur.groupId).find((r) => r.state === 'done');
    return { kind: 'already', by: done?.pressedBy ?? t('buttons.outcome.alreadyOther'), row: cur };
  }

  const what = actionOf(row);
  const audit = (target: string, details: Record<string, unknown>) =>
    logAudit(deps.db, { userId: who.userId ?? null, action: 'rule.button', target, details: { rule: row.ruleId, boton: row.label, canal: who.channel, by: who.name, ...details } }, deps.clock);
  const casa = casaState(deps);
  const dev = what.kind === 'casa' ? casa.devices[what.entityId] : undefined;
  const label = what.kind === 'casa' && dev ? (resolveAction(dev, casaInput(dev, what)) as { label?: string }).label ?? what.action : '';
  const runKind = what.kind === 'media_torrents' ? 'media' : 'casa';
  const runTarget =
    what.kind === 'casa' ? `casa:${what.entityId}`
    : what.kind === 'docker' ? `container:${what.container}`
    : what.kind === 'camera_motion' ? `casa:cameras:${what.scope}`
    : what.kind === 'media_torrents' ? 'media:downloads'
    : `boton:${row.ruleId}`;
  const run = startActivityRun(deps, {
    kind: runKind,
    target: runTarget,
    userId: who.userId ?? null,
    by: who.name,
    details: {
      title: what.kind === 'casa' ? `${dev?.name ?? what.entityId} · ${label}` : t('buttons.press.title', { label: row.label }),
      boton: row.label,
      canal: t(`buttons.press.channel.${row.channel}` as MessageKey),
      regla: row.ruleName,
    },
  });

  let reason = '';
  if (what.kind === 'casa') {
    run.step(label || t('buttons.press.action'));
    try {
      const r = await runCasaAction(deps, what, { casa }, audit);
      if (!r.ok) reason = r.reason;
    } catch (e) {
      reason = (e as Error).message ? t('buttons.press.haNoResponse') : t('buttons.press.unknownFailure');
      audit(`casa:${what.entityId}`, { error: (e as Error).message });
    }
  } else if (what.kind === 'docker') {
    run.step(`${what.op} ${what.container}`);
    if (!deps.docker) {
      reason = 'Docker unavailable';
    } else {
      try {
        await runDockerAction({ ...deps, docker: deps.docker }, null, what.container, what.op);
        audit(`docker:${what.container}`, { action: what.op });
      } catch (e) {
        reason = (e as Error).message || t('buttons.press.unknownFailure');
        audit(`docker:${what.container}`, { action: what.op, error: reason });
      }
    }
  } else if (what.kind === 'camera_motion') {
    run.step(row.label || t('buttons.press.action'));
    try {
      const res = setOnvifCamerasMotionAlerts(
        deps.db,
        { scope: what.scope, cameraId: what.cameraId?.trim(), enabled: what.enabled },
        now,
      );
      audit(`casa:cameras:${what.scope}`, {
        action: what.enabled ? 'motion_alerts_on' : 'motion_alerts_off',
        scope: what.scope,
        ...(what.cameraId ? { cameraId: what.cameraId } : {}),
        matched: res.matched,
        changed: res.changed,
      });
      if (res.changed > 0 && deps.hub?.hasSubscribers('casa.state')) {
        deps.hub.publish('casa.state', casaState(deps));
      }
      if (res.matched === 0) reason = 'No matching camera';
    } catch (e) {
      reason = (e as Error).message || t('buttons.press.unknownFailure');
    }
  } else if (what.kind === 'media_torrents') {
    run.step(row.label || t('buttons.press.action'));
    if (!deps.mediaService) {
      reason = 'Media unavailable';
    } else {
      try {
        await deps.mediaService.toggleAllDownloads(what.pause);
        audit('media:downloads', { action: what.pause ? 'pause' : 'resume' });
      } catch (e) {
        reason = (e as Error).message || t('buttons.press.unknownFailure');
        audit('media:downloads', { action: what.pause ? 'pause' : 'resume', error: reason });
      }
    }
  } else {
    audit(`boton:${row.id}`, { action: 'dismiss' });
  }

  if (reason) {
    run.fail(reason);
    const line = failLine(what, reason);
    releaseFailed(deps.db, id, line);
    return { kind: 'failed', row: getButton(deps.db, id)!, line, reason };
  }
  run.done();

  const line = doneLine(what, who.name, now, dev);
  const log = [...metaOf(row).log, line];
  finishDone(deps.db, row, line, log);
  const then = thenOf(row);
  let next: ButtonRow | undefined;
  if (then) {
    // The new button is another logical message: single use and with its own expiry.
    next = registerGroup(deps.db, now, { ruleId: row.ruleId, ruleName: row.ruleName, channel: row.channel, chatId: row.chatId, topic: row.topic, alertId: row.alertId, ttlMinutes: row.ttlMinutes, meta: { ...metaOf(row), log } }, [then])[0];
    if (row.messageId != null) setMessage(deps.db, next.groupId, row.messageId);
    next = getButton(deps.db, next.id)!;
  }
  markCleaned(deps.db, row.groupId);
  if (row.channel === 'alert') deps.alertsRealtime?.trigger(true);
  return { kind: 'done', row: getButton(deps.db, id)!, line, next };
}

/**
 * Puts on each alert its pending buttons, the note about what was done (or that they expired) and its photo.
 * Buttons are created when the rule fires; here they are only read, so they work the same for event and state alerts.
 */
export function decorateAlerts(deps: AppDeps, alerts: AlertItem[]): AlertItem[] {
  if (!alerts.length) return alerts;
  const now = nowOf(deps);
  const rows = rowsForAlerts(deps.db, alerts.map((a) => a.id));
  return alerts.map((a) => {
    const photoUrl = photoUrlFor(deps, a.id);
    const mine = rows.get(a.id);
    if (!mine?.length) return photoUrl ? { ...a, photoUrl } : a;
    const links = metaOf(mine[0]).links;
    const liveAll = liveOf(mine, now);
    // Rows come from newest to oldest: within the message, buttons keep their order.
    const live = liveAll.filter((r) => r.groupId === liveAll[0].groupId).reverse();
    const lastDone = mine.find((r) => r.state === 'done');
    const out: AlertItem = { ...a, ...(photoUrl ? { photoUrl } : {}), ...(links?.length ? { links } : {}) };
    if (live.length) {
      out.buttons = live.map((r) => ({ id: r.id, label: r.label }));
      out.buttonsExpireAt = Math.min(...live.map((r) => r.expiresAt));
    }
    const lines = lastDone ? [...metaOf(lastDone).log] : [];
    const failed = live.find((r) => r.state === 'failed' && r.result);
    if (failed) lines.push(failed.result!);
    if (!live.length && mine.every((r) => r.state === 'expired' || r.state === 'done' || r.state === 'cancelled' || r.state === 'link')) {
      const exp = mine.find((r) => r.state === 'expired');
      if (exp) {
        lines.push(t('buttons.outcome.expiredAt', { time: hhmmOf(exp.expiresAt) }));
        out.buttonsExpired = true;
      }
    }
    if (lines.length) out.buttonsNote = lines.join('\n');
    return out;
  });
}

export type { ButtonDo };
