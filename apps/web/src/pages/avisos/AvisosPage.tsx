import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQueryClient } from '@tanstack/react-query';
import type { AlertItem, AlertLevel, AlertSource } from '@vigiarr/shared';
import { Card, useConfirm, errorText, type ConfirmAsk } from '../../ui/kit';
import { api, ApiError } from '../../api';
import { useAvisos, useDismissAviso, useResetAvisos } from './useAvisos';
import { fmtBytes } from '../../ui/format';

const LEVELS: { id: AlertLevel; color: string; icon: string }[] = [
  { id: 'critico', color: 'var(--error, #ef4444)', icon: 'dangerous' },
  { id: 'grave', color: '#f2884b', icon: 'warning' },
  { id: 'aviso', color: 'var(--warn, #f2b544)', icon: 'error' },
  { id: 'info', color: 'var(--accent)', icon: 'info' },
];
const LEVEL = Object.fromEntries(LEVELS.map((l) => [l.id, l])) as Record<AlertLevel, (typeof LEVELS)[number]>;

const SOURCES: { id: AlertSource; icon: string }[] = [
  { id: 'casa', icon: 'home' },
  { id: 'servidor', icon: 'dns' },
  { id: 'docker', icon: 'deployed_code' },
  { id: 'media', icon: 'movie' },
];
const SOURCE = Object.fromEntries(SOURCES.map((s) => [s.id, s])) as Record<AlertSource, (typeof SOURCES)[number]>;

/** Alerts of the same type that are grouped into an expandable row when there are 3 or more. */
const GROUPS: { prefix: string; titleKey: string; icon: string }[] = [
  { prefix: 'casa:unavailable:', titleKey: 'groups.unavailable', icon: 'signal_disconnected' },
  { prefix: 'casa:battery:', titleKey: 'groups.battery', icon: 'battery_alert' },
  { prefix: 'docker:container:update:', titleKey: 'groups.update', icon: 'upgrade' },
];

function timeAgo(ts: number, t: TFunction<'alerts'>) {
  const m = Math.floor((Date.now() - ts) / 60_000);
  if (m < 1) return t('ago.now');
  if (m < 60) return t('ago.minutes', { count: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('ago.hours', { count: h });
  const d = Math.floor(h / 24);
  return t('ago.days', { count: d });
}

const RANK: Record<AlertLevel, number> = { critico: 0, grave: 1, aviso: 2, info: 3 };

type Row = { kind: 'one'; alert: AlertItem } | { kind: 'group'; key: string; titleKey: string; icon: string; level: AlertLevel; alerts: AlertItem[] };

/** Merges repetitive alerts (disconnected, batteries…) into a single row; the rest are left as they are, in their order. */
export function groupAlerts(alerts: AlertItem[]): Row[] {
  const rows: Row[] = [];
  const done = new Set<string>();
  for (const a of alerts) {
    if (done.has(a.id)) continue;
    const g = GROUPS.find((x) => a.id.startsWith(x.prefix));
    const same = g ? alerts.filter((x) => x.id.startsWith(g.prefix)) : [];
    if (g && same.length >= 3) {
      same.forEach((x) => done.add(x.id));
      const level = same.reduce<AlertLevel>((best, x) => (RANK[x.level] < RANK[best] ? x.level : best), 'info');
      rows.push({ kind: 'group', key: g.prefix, titleKey: g.titleKey, icon: g.icon, level, alerts: same });
    } else {
      done.add(a.id);
      rows.push({ kind: 'one', alert: a });
    }
  }
  return rows;
}

/** `user`: without it (tests) the actions are shown; family members are not shown the admin ones. */
export function AvisosPage({ user }: { user?: { role: string } } = {}) {
  const { t } = useTranslation('alerts');
  const canAct = !user || user.role === 'admin';
  const { data, isLoading, refetch, isFetching } = useAvisos();
  const dismiss = useDismissAviso();
  const reset = useResetAvisos();
  const { ask, dlg } = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawLevel = searchParams.get('level');
  const rawSource = searchParams.get('source');
  const level: AlertLevel | 'all' =
    rawLevel === 'critico' || rawLevel === 'grave' || rawLevel === 'aviso' || rawLevel === 'info' ? rawLevel : 'all';
  const source: AlertSource | 'all' =
    rawSource === 'docker' || rawSource === 'servidor' || rawSource === 'casa' || rawSource === 'media' ? rawSource : 'all';
  const setLevel = (next: AlertLevel | 'all') => {
    const sp = new URLSearchParams(searchParams);
    if (next === 'all') sp.delete('level');
    else sp.set('level', next);
    setSearchParams(sp, { replace: true });
  };
  const setSource = (next: AlertSource | 'all') => {
    const sp = new URLSearchParams(searchParams);
    if (next === 'all') sp.delete('source');
    else sp.set('source', next);
    setSearchParams(sp, { replace: true });
  };

  const all = data?.alerts ?? [];
  const filtered = all.filter((a) => (level === 'all' || a.level === level) && (source === 'all' || a.source === source));
  const rows = groupAlerts(filtered);
  const count = (l: AlertLevel) => all.filter((a) => a.level === l && (source === 'all' || a.source === source)).length;
  const bySource = (s: AlertSource) => all.filter((a) => a.source === s && (level === 'all' || a.level === level)).length;

  return (
    <div className="flex flex-col gap-4 w-full min-w-0 pb-10">
      {dlg}
      <header className="flex items-center justify-between gap-x-3 gap-y-2 flex-wrap">
        <h1 className="page-title font-title text-2xl font-bold tracking-tight shrink-0">{t('title')}</h1>
        <div className="flex items-center gap-1.5 flex-wrap ml-auto">
          <button type="button" onClick={() => refetch()} disabled={isFetching} aria-label={t('refresh')} title={t('refresh')} className="c-act w-9 h-9 rounded-[11px] grid place-items-center bg-surface border border-border hover:bg-surface-2 shrink-0">
            <span aria-hidden className={`ms text-[19px] ${isFetching ? 'animate-spin' : ''}`}>refresh</span>
          </button>
          {canAct && (
            <Link
              to="/ajustes/alertas"
              aria-label={t('configure')}
              title={t('configure')}
              className="h-9 px-2.5 sm:px-3 rounded-[11px] bg-surface border border-border hover:bg-surface-2 text-sm font-semibold inline-flex items-center gap-1.5 text-ink no-underline shrink-0"
            >
              <span aria-hidden className="ms text-[18px]">tune</span>
              <span className="hidden sm:inline">{t('configure')}</span>
            </Link>
          )}
          {canAct && (
            <button
              type="button"
              onClick={() => ask({ title: t('restore.confirmTitle'), message: t('restore.confirmMessage'), confirmLabel: t('restore.confirm'), run: () => reset.mutate() })}
              disabled={reset.isPending}
              className="h-9 px-2.5 sm:px-3 rounded-[11px] bg-surface border border-border hover:bg-surface-2 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span aria-hidden className="ms text-[18px]">restore</span>{t('restore.button')}
            </button>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-2 min-w-0">
        <div className="c-seg self-start max-w-full flex-nowrap overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap" role="radiogroup" aria-label={t('filters.level')}>
          <button type="button" role="radio" aria-checked={level === 'all'} onClick={() => setLevel('all')} className="shrink-0">
            {t('filters.all')} <b className="ml-1 tabular-nums">{source === 'all' ? all.length : all.filter((a) => a.source === source).length}</b>
          </button>
          {LEVELS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={level === l.id} onClick={() => setLevel(level === l.id ? 'all' : l.id)} className="shrink-0">
              <i aria-hidden className="w-2 h-2 rounded-full inline-block mr-1.5" style={{ background: l.color }} />
              {t(`levels.${l.id}.plural`)} <b className="ml-1 tabular-nums">{count(l.id)}</b>
            </button>
          ))}
        </div>
        <div className="flex gap-1.5 flex-nowrap overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap" role="group" aria-label={t('filters.source')}>
          {SOURCES.map((s) => {
            const on = source === s.id;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                onClick={() => setSource(on ? 'all' : s.id)}
                className={`shrink-0 h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border ${on ? 'bg-selected-bg text-selected-ink border-transparent' : 'bg-surface border-border text-ink hover:bg-surface-2'}`}
              >
                <span aria-hidden className="ms text-[15px]">{s.icon}</span>
                {t(`sources.${s.id}`)}
                <span className="tabular-nums opacity-70">{bySource(s.id)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {isLoading ? (
        <Card className="!p-6 text-center c-sub"><span role="status">{t('loading')}</span></Card>
      ) : rows.length === 0 ? (
        <Card className="!p-8 flex flex-col items-center text-center gap-2">
          <span aria-hidden className="ms text-[34px]" style={{ color: 'var(--ok)' }}>check_circle</span>
          <h2 className="text-base font-bold">{all.length === 0 ? t('empty.title') : t('empty.filteredTitle')}</h2>
          <p className="c-sub text-sm">{all.length === 0 ? t('empty.message') : t('empty.filteredMessage')}</p>
          {all.length > 0 && (
            <button type="button" className="text-sm font-semibold text-[var(--accent)]" onClick={() => { setLevel('all'); setSource('all'); }}>
              {t('empty.showAll', { count: all.length })}
            </button>
          )}
        </Card>
      ) : (
        <Card className="!p-1.5">
          <ul className="flex flex-col">
            {rows.map((r) =>
              r.kind === 'one' ? (
                <AlertRow key={r.alert.id} alert={r.alert} canAct={canAct} onDismiss={(id) => dismiss.mutate(id)} onAsk={ask} />
              ) : (
                <GroupRow key={r.key} row={r} canAct={canAct} onDismiss={(id) => dismiss.mutate(id)} onAsk={ask} />
              ),
            )}
          </ul>
        </Card>
      )}
    </div>
  );
}

function LevelMark({ level, icon }: { level: AlertLevel; icon: string }) {
  const l = LEVEL[level];
  return (
    <span className="w-9 h-9 rounded-xl grid place-items-center shrink-0" style={{ background: `color-mix(in srgb, ${l.color} 16%, transparent)`, color: l.color }}>
      <span aria-hidden className="ms text-[20px]">{icon}</span>
    </span>
  );
}

function Meta({ alert }: { alert: AlertItem }) {
  const { t } = useTranslation('alerts');
  const l = LEVEL[alert.level];
  const channels = alert.notifiedChannels ?? [];
  return (
    <div className="c-sub !text-[11.5px] flex items-center gap-1.5 flex-wrap">
      <span className="font-semibold" style={{ color: l.color }}>{t(`levels.${alert.level}.singular`)}</span>
      <span aria-hidden>·</span>
      <span>{SOURCE[alert.source] ? t(`sources.${alert.source}`) : alert.source}</span>
      <span aria-hidden>·</span>
      <span>{timeAgo(alert.timestamp, t)}</span>
      {channels.includes('telegram') && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-400 border border-sky-500/25 font-semibold text-[10.5px]">
          <span aria-hidden className="ms text-[12px]">send</span>
          {t('notified.telegram')}
        </span>
      )}
      {channels.includes('ntfy') && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 font-semibold text-[10.5px]">
          <span aria-hidden className="ms text-[12px]">notifications_active</span>
          {t('notified.ntfy')}
        </span>
      )}
    </div>
  );
}

/** Camera photo, single-use buttons and what was done with them (or that they expired), under the alert. */
function AlertExtras({ alert }: { alert: AlertItem }) {
  const { t } = useTranslation('alerts');
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const buttons = alert.buttons ?? [];
  const note = alert.buttonsNote?.split('\n').filter(Boolean) ?? [];
  const expired = note.length > 0 && !!alert.buttonsExpired;
  const mins = alert.buttonsExpireAt ? Math.max(1, Math.ceil((alert.buttonsExpireAt - Date.now()) / 60_000)) : null;

  async function press(id: string) {
    setBusy(id);
    setMsg(null);
    try {
      const r = await api<{ ok: boolean; text?: string }>(`/avisos/boton/${id}`, { method: 'POST' });
      setMsg({ ok: true, text: r.text ?? t('extras.done') });
    } catch (e) {
      const err = e as ApiError;
      setMsg({ ok: false, text: err.detail ?? errorText(err.code) ?? t('extras.failed') });
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ['avisos'] });
    }
  }

  return (
    <div className="col-start-2 col-span-2 sm:col-span-3 grid gap-2 min-w-0">
      {alert.photoUrl && <img src={alert.photoUrl} alt={t('extras.cameraPhoto')} loading="lazy" className="rounded-xl w-full max-w-sm max-h-56 object-cover bg-surface-2 border border-[var(--border)]" />}
      {note.map((line, i) => (
        <div key={i} className="text-[12.5px] flex items-center gap-1.5" style={{ color: expired && i === note.length - 1 ? 'var(--muted)' : 'var(--ok)' }}>
          <span aria-hidden className="ms text-[17px]">{expired && i === note.length - 1 ? 'timer_off' : 'check_circle'}</span>
          <span>{line}</span>
        </div>
      ))}
      {buttons.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {buttons.map((b, i) => (
            <button
              key={b.id}
              type="button"
              disabled={busy !== null}
              onClick={() => void press(b.id)}
              className={`h-9 px-3.5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 ${i === 0 ? 'bg-selected-bg text-selected-ink' : 'bg-surface-2 border border-border hover:bg-surface-3'}`}
            >
              {busy === b.id && <span aria-hidden className="ms text-[16px] animate-spin">progress_activity</span>}
              {b.label}
            </button>
          ))}
          {mins !== null && <span className="c-sub !text-[11.5px]">{t('extras.expiresIn', { count: mins })}</span>}
        </div>
      )}
      {(alert.links?.length ?? 0) > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {alert.links!.map((l) => (
            <a key={l.url + l.label} href={l.url} target={/^https?:\/\//.test(l.url) && !l.url.startsWith(window.location.origin) ? '_blank' : undefined} rel="noreferrer" className="h-9 px-3.5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 bg-surface-2 border border-border hover:bg-surface-3">
              {l.label}<span aria-hidden className="ms text-[15px]">open_in_new</span>
            </a>
          ))}
        </div>
      )}
      {msg && (
        <div role="status" className="text-[12.5px]" style={{ color: msg.ok ? 'var(--ok)' : 'var(--bad-ink, var(--error))' }}>
          {msg.text}
        </div>
      )}
    </div>
  );
}

function AlertRow({ alert, canAct, onDismiss, onAsk, nested }: { alert: AlertItem; canAct: boolean; onDismiss: (id: string) => void; onAsk: (a: ConfirmAsk) => void; nested?: boolean }) {
  const { t } = useTranslation('alerts');
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const qa = alert.quickAction;
  // External links (http…) open separately; internal ones through the router.
  const external = alert.href && /^https?:\/\//.test(alert.href);

  async function run() {
    if (!qa) return;
    setRunning(true);
    setErr(null);
    try {
      const res = await api<{ deleted?: unknown[]; freedBytes?: number } | undefined>(qa.endpoint.replace(/^\/api/, ''), { method: qa.method || 'POST', json: qa.body });
      // If the action says what it did (e.g. clean volumes), that is shown; if not, "Done".
      const n = Array.isArray(res?.deleted) ? res!.deleted.length : null;
      setDone(n !== null ? (res?.freedBytes ? t('row.deletedFreed', { count: n, size: fmtBytes(res.freedBytes) }) : t('row.deleted', { count: n })) : t('row.done'));
      qc.invalidateQueries({ queryKey: ['avisos'] });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
      setTimeout(() => setDone(null), 6000);
    } catch (e) {
      setErr(errorText((e as ApiError).code) ?? t('row.failed'));
    } finally {
      setRunning(false);
    }
  }

  return (
    <li className={`grid grid-cols-[36px_minmax(0,1fr)_auto] sm:grid-cols-[36px_minmax(0,1fr)_auto_auto] gap-x-2.5 sm:gap-x-3 gap-y-2 items-start sm:items-center px-2.5 py-2.5 ${nested ? 'rounded-xl' : 'border-b border-[var(--border)] last:border-b-0'}`}>
      <LevelMark level={alert.level} icon={alert.icon} />
      <div className="min-w-0">
        <div className="text-[14px] font-semibold leading-snug break-words">{alert.title}</div>
        <div className="text-[12.5px] text-[var(--ink-2,var(--muted))] line-clamp-2 break-words">{alert.detail}</div>
        <Meta alert={alert} />
      </div>
      {canAct && (
        <button
          type="button"
          onClick={() => onDismiss(alert.id)}
          aria-label={t('row.dismissAria', { title: alert.title })}
          title={t('row.dismissTitle')}
          className="c-act w-9 h-9 sm:w-8 sm:h-8 rounded-[10px] grid place-items-center hover:bg-surface-2 shrink-0 sm:col-start-4 sm:row-start-1"
        >
          <span aria-hidden className="ms text-[18px]">close</span>
        </button>
      )}
      {(err || (canAct && qa) || alert.href) && (
        <div className="col-start-2 col-span-2 sm:col-start-3 sm:col-span-1 sm:row-start-1 flex items-center gap-1.5 flex-wrap justify-start sm:justify-end">
          {err && <span className="text-xs" style={{ color: 'var(--bad-ink, var(--error))' }}>{err}</span>}
          {canAct && qa && (
            <button
              type="button"
              disabled={running}
              onClick={() => (qa.confirmTitle ? onAsk({ title: qa.confirmTitle, confirmLabel: qa.label, run: () => void run() }) : void run())}
              className="h-9 sm:h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 bg-selected-bg text-selected-ink disabled:opacity-60"
            >
              <span aria-hidden className={`ms text-[16px] ${running ? 'animate-spin' : ''}`}>{running ? 'progress_activity' : done ? 'check' : (qa.icon ?? 'bolt')}</span>
              {done ?? qa.label}
            </button>
          )}
          {alert.href &&
            (external ? (
              <a href={alert.href} target="_blank" rel="noreferrer" className="h-9 sm:h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-surface-2 hover:bg-surface-3">
                {alert.actionLabel || t('row.view')}<span aria-hidden className="ms text-[15px]">open_in_new</span>
              </a>
            ) : (
              <Link to={alert.href} className="h-9 sm:h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-surface-2 hover:bg-surface-3">
                {alert.actionLabel || t('row.view')}<span aria-hidden className="ms text-[15px]">arrow_forward</span>
              </Link>
            ))}
        </div>
      )}
      {(alert.photoUrl || alert.buttons?.length || alert.buttonsNote || alert.links?.length) && <AlertExtras alert={alert} />}
    </li>
  );
}

function GroupRow({ row, canAct, onDismiss, onAsk }: { row: Extract<Row, { kind: 'group' }>; canAct: boolean; onDismiss: (id: string) => void; onAsk: (a: ConfirmAsk) => void }) {
  const { t } = useTranslation('alerts');
  const [open, setOpen] = useState(false);
  const names = row.alerts.map((a) => a.subject ?? a.title);
  const preview = names.slice(0, 4).join(', ') + (names.length > 4 ? t('groups.more', { count: names.length - 4 }) : '');
  return (
    <li className="border-b border-[var(--border)] last:border-b-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="w-full text-left grid grid-cols-[36px_minmax(0,1fr)_auto] gap-x-3 items-center px-2.5 py-2.5">
          <LevelMark level={row.level} icon={row.icon} />
          <span className="min-w-0">
            <span className="block text-[14px] font-semibold">{t(row.titleKey, { count: row.alerts.length })}</span>
            <span className="block text-[12.5px] text-[var(--ink-2,var(--muted))] truncate">{preview}</span>
          </span>
          <span aria-hidden className="ms text-[20px] text-[var(--muted)]">{open ? 'expand_less' : 'expand_more'}</span>
        </button>
        {canAct && (
          <button
            type="button"
            title={t('dismiss')}
            aria-label={t('dismiss')}
            onClick={() => row.alerts.forEach((a) => onDismiss(a.id))}
            className="c-act w-8 h-8 mr-1.5 rounded-[10px] grid place-items-center text-muted hover:text-ink hover:bg-surface-2"
          >
            <span aria-hidden className="ms text-[18px]">done_all</span>
          </button>
        )}
      </div>
      {open && (
        <ul className="pl-4 pb-1">
          {row.alerts.map((a) => (
            <AlertRow key={a.id} alert={a} canAct={canAct} onDismiss={onDismiss} onAsk={onAsk} nested />
          ))}
        </ul>
      )}
    </li>
  );
}
