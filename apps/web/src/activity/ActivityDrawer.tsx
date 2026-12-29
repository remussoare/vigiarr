import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import type { PublicUser } from '@vigiarr/shared';
import { fmtBytes } from '../ui/format';
import { agoRel, byLabel, fmtDur, kindIcon, stepDurs, useActivityFeed, useNow, type ActivityItem, type HistFilter, type ScheduledJob } from './useActivity';

function StepIcon({ ok, current }: { ok: boolean | null; current: boolean }) {
  if (current) return <span aria-hidden className="ms text-[18px] text-[var(--selected-bg)] animate-spin">progress_activity</span>;
  if (ok) return <span aria-hidden className="ms text-[18px] text-[var(--ok)]">check</span>;
  if (ok === false) return <span aria-hidden className="ms text-[18px] text-[var(--error)]">close</span>;
  return <span aria-hidden className="ms text-[18px] text-muted">radio_button_unchecked</span>;
}

function Steps({ steps, finishedAt }: { steps: NonNullable<ActivityItem['steps']>; finishedAt: number | null }) {
  const durs = stepDurs(steps, finishedAt);
  return (
    <div className="flex flex-col gap-[7px] mt-2.5">
      {steps.map((s, i) => (
        <div key={i} className={`flex items-center gap-2 text-[13px] ${s.ok === null ? (i === steps.length - 1 && finishedAt === null ? 'font-semibold' : 'opacity-45') : s.ok ? '' : 'text-[var(--error)]'}`}>
          <StepIcon ok={s.ok} current={s.ok === null && finishedAt === null && i === steps.length - 1} />
          <span>{s.label}</span>
          {durs[i] != null && <span className="ml-auto text-[11px] text-muted whitespace-nowrap">{fmtDur(durs[i])}</span>}
        </div>
      ))}
    </div>
  );
}

/** 34×34 icon box with the theme background (same as the app icons). */
function IconBox({ icon }: { icon: string }) {
  return (
    <span className="w-[34px] h-[34px] rounded-[11px] bg-[var(--icon-bg,#fff)] grid place-items-center shadow-sm border border-border shrink-0">
      <span aria-hidden className="ms text-[19px] text-[var(--ink-2)]">{icon}</span>
    </span>
  );
}

/** Collapsible drawer section (Scheduled starts closed). */
function Section({ title, count, defaultOpen, children }: { title: string; count?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <section>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex items-center gap-2 w-full text-left mt-1 mb-1">
        <span className="mono-label">{title}</span>
        {count ? <span aria-hidden className="text-[11px] text-muted">{count}</span> : null}
        <span aria-hidden className="ms text-[18px] text-muted ml-auto">{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && children}
    </section>
  );
}

function RunCard({ item, me, now, defaultOpen }: { item: ActivityItem; me: string; now: number; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="bg-surface border border-border rounded-2xl p-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex items-center gap-2.5 w-full text-left">
        <IconBox icon={kindIcon(item.kind)} />
        <span className="min-w-0 flex-1">
          <b className="text-[13.5px] block truncate">{item.title}</b>
          <span className="c-sub !text-[11.5px] block truncate">{byLabel(item.by, me)} · {agoRel(item.startedAt, now)}</span>
        </span>
        <span className="text-[11.5px] text-muted whitespace-nowrap flex items-center gap-1.5">
          <span aria-hidden className="ms text-[15px] text-[var(--selected-bg)] animate-spin">progress_activity</span>
          {fmtDur(now - item.startedAt)}
        </span>
      </button>
      {open && item.steps?.length ? <Steps steps={item.steps} finishedAt={item.finishedAt} /> : null}
    </div>
  );
}

/** Reason for the failure (when failed); for the administrator, also the technical detail and the output (family members never receive them). */
function FailNote({ error, detail, logTail }: { error?: string; detail?: string; logTail?: string }) {
  const { t } = useTranslation('activity');
  const [showLog, setShowLog] = useState(false);
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {error && (
        <p role="alert" className="text-[11.5px] text-[var(--error)] flex gap-1.5 items-start leading-snug">
          <span aria-hidden className="ms text-[16px] shrink-0">error</span>
          <span>{error}</span>
        </p>
      )}
      {detail && <p className="text-[11px] text-muted font-mono leading-snug break-words select-text">{detail}</p>}
      {logTail && (
        <div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowLog((v) => !v);
            }}
            className="text-[11px] font-semibold text-muted hover:text-ink flex items-center gap-1 transition-colors cursor-pointer"
          >
            <span aria-hidden className="ms text-[16px]">{showLog ? 'expand_less' : 'terminal'}</span>
            <span>{showLog ? t('output.hide') : t('output.show')}</span>
          </button>
          {showLog && (
            <pre className="mt-1.5 p-2.5 rounded-lg bg-surface-2 border border-border font-mono text-[10.5px] text-ink overflow-x-auto max-h-52 whitespace-pre-wrap leading-tight select-text">
              {logTail}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** Status badge of a history row, with a Material icon. */
function StatusBadge({ item }: { item: ActivityItem }) {
  const { t } = useTranslation('activity');
  const base = 'text-[11px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1';
  if (item.status === 'passed') return <span className={`${base} text-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_14%,transparent)]`}><span aria-hidden className="ms text-[14px]">check_circle</span>{t('status.passed')}</span>;
  if (item.status === 'neutral') return <span className={`${base} text-muted bg-surface-2`}><span aria-hidden className="ms text-[14px]">help</span>{item.statusLabel ?? t('status.noResult')}</span>;
  return <span className={`${base} text-[var(--error)] bg-[color-mix(in_srgb,var(--error)_12%,transparent)]`}><span aria-hidden className="ms text-[14px]">error</span>{t('status.failed')}</span>;
}

/**
 * History row: accordion closed by default; with nothing to expand there is no accordion
 * (no button or chevron): the row is informational. The failure reason is shown in the row itself, on one line.
 */
function HistoryRow({ item, me, now }: { item: ActivityItem; me: string; now: number }) {
  const { t } = useTranslation('activity');
  const [open, setOpen] = useState(false);
  const logTail = item.details?.logTail as string | undefined;
  const detail = (item.details?.detail ?? item.details?.error) as string | undefined;
  const failed = item.status === 'failed' || item.status === 'neutral';
  const reason = failed ? item.error : null;
  const expandable = !!item.steps?.length || !!logTail || !!detail;
  const freed = item.kind === 'clean' ? (item.details?.freedBytes as number | undefined) : undefined;
  // A button press or a send with buttons states the detail ("Button “Open” · Telegram · Carlos · rule …").
  const sub = item.details?.sub as string | undefined;
  const botonLine = !sub && item.details?.boton ? t('history.buttonLine', { button: String(item.details.boton), channel: String(item.details.canal), rule: String(item.details.regla) }) : sub;
  const head = (
    <>
      <IconBox icon={(item.details?.icon as string | undefined) ?? kindIcon(item.kind)} />
      <span className="min-w-0 flex-1">
        <span className="text-[13.5px] font-semibold block truncate">{item.title}</span>
        {botonLine && <span className="c-sub !text-[11px] block truncate" data-testid="activity-sub">{botonLine}</span>}
        <span className="c-sub !text-[11px] block truncate">
          {agoRel(item.startedAt, now)} · {byLabel(item.by, me)}
          {item.finishedAt && item.finishedAt - item.startedAt >= 1000 ? ` · ${fmtDur(item.finishedAt - item.startedAt)}` : ''}
          {freed ? ` · ${t('history.freed', { size: fmtBytes(freed) })}` : ''}
        </span>
        {reason && <span className="block truncate text-[11px] text-[var(--error)]" title={reason} data-testid="fail-reason">{reason}</span>}
      </span>
      <StatusBadge item={item} />
      {expandable && <span aria-hidden className="ms text-[18px] text-muted">{open ? 'expand_less' : 'expand_more'}</span>}
    </>
  );
  const note =
    open && (failed || detail || logTail) ? (
      <FailNote
        error={failed ? (item.error ?? item.statusLabel ?? t('status.noResult')) : undefined}
        detail={detail}
        logTail={logTail}
      />
    ) : null;
  return (
    <div className="border-b border-border last:border-b-0">
      {expandable ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex items-center gap-2.5 w-full text-left py-2">
          {head}
        </button>
      ) : (
        <div className="flex items-center gap-2.5 w-full text-left py-2">{head}</div>
      )}
      {expandable && open && <div className="pb-2.5 pl-11">{item.steps?.length ? <Steps steps={item.steps} finishedAt={item.finishedAt} /> : null}{note}</div>}
    </div>
  );
}

/** Year, month, day, hour and weekday of an instant in the given time zone (the server's). */
function inZone(ms: number, tz?: string) {
  const mk = (zone?: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date(ms));
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = mk(tz);
  } catch {
    parts = mk(undefined);
  }
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), h: Number(get('hour')), wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')) };
}

/** "today 03:00", "tomorrow 03:00", "Sunday 03:00", "12/11 03:00", in the server time zone. */
export function whenNext(ts: number, tz?: string, nowMs: number = Date.now()): string {
  const d = inZone(ts, tz);
  const n = inZone(nowMs, tz);
  const t = `${String(d.h).padStart(2, '0')}:00`;
  const diff = Math.round((Date.UTC(d.y, d.m - 1, d.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86_400_000);
  const tr = (key: string, o?: Record<string, unknown>) => i18n.t(`activity:${key}`, o) as string;
  if (diff <= 0) return tr('when.today', { time: t });
  if (diff === 1) return tr('when.tomorrow', { time: t });
  if (diff < 7) return tr('when.weekday', { day: tr(`weekdays.${d.wd}`), time: t });
  return tr('when.date', { d: d.d, m: d.m, time: t });
}

function LastIcon({ status }: { status: ScheduledJob['lastStatus'] }) {
  const [icon, cls] =
    status === 'passed' ? ['check_circle', 'text-[var(--ok)]']
    : status === 'failed' ? ['error', 'text-[var(--error)]']
    : status === 'neutral' ? ['help', 'text-muted']
    : status === 'running' ? ['progress_activity', 'text-[var(--selected-bg)] animate-spin']
    : [null, ''];
  return icon ? <span aria-hidden className={`ms text-[13px] align-[-2px] ${cls}`}>{icon}</span> : null;
}

function ScheduledRow({ job, tz, now }: { job: ScheduledJob; tz?: string; now: number }) {
  const { t } = useTranslation('activity');
  return (
    <div className="flex items-center gap-2.5 py-[7px]">
      <IconBox icon={kindIcon(job.key)} />
      <span className="min-w-0 flex-1">
        <b className="text-[13.5px] block truncate">{job.title}</b>
        <span className="c-sub !text-[11px] block truncate">{job.cadence}</span>
      </span>
      <span className="text-right text-[10.5px] text-muted leading-snug whitespace-nowrap">
        {!job.active ? (
          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full text-muted bg-surface-2">{t('scheduled.inactive')}</span>
        ) : (
          <>
            {job.lastAt ? <>{t('scheduled.last')} <LastIcon status={job.lastStatus} /> {agoRel(job.lastAt, now)}<br /></> : <>{t('scheduled.never')}<br /></>}
            {job.nextAt && job.nextAt > now ? <>{t('scheduled.next', { when: whenNext(job.nextAt, tz, now) })}</> : null}
          </>
        )}
      </span>
    </div>
  );
}

const HIST_FILTERS: HistFilter[] = ['all', 'passed', 'failed', 'scheduled'];

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/**
 * Activity center: right-hand side drawer (not a page) with what is running,
 * the scheduled tasks and the expandable history. Live through `activity.now`.
 * While it is open, the page behind it does not scroll (only the drawer), focus stays
 * inside and, on close, returns to the button that opened it.
 */
export function ActivityDrawer({ user, onClose }: { user: PublicUser; onClose: () => void }) {
  const { t } = useTranslation('activity');
  const isAdmin = user.role === 'admin';
  const [filter, setFilter] = useState<HistFilter>('all');
  const { running, scheduled, history: shown, allHistory: history, more, tz, loadMore, loadingMore, loading } = useActivityFeed(filter);
  const [scrolled, setScrolled] = useState(false);
  const now = useNow(1000);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', esc);
      document.body.style.overflow = prev;
      const o = opener.current;
      if (o && document.contains(o)) o.focus();
    };
  }, [onClose]);
  // Focus does not leave the drawer: Tab and Shift+Tab wrap around inside it.
  function trap(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!items.length) return e.preventDefault();
    const first = items[0];
    const last = items[items.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === panel.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  }
  return createPortal(
    <div className="fixed inset-0 z-50" onClick={onClose}>
      <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--ink)_30%,transparent)]" aria-hidden />
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('title')} onClick={(e) => e.stopPropagation()} onKeyDown={trap}
        className="drawer-in absolute top-0 right-0 bottom-0 w-full sm:w-[420px] sm:border sm:border-border sm:border-r-0 rounded-none sm:rounded-l-[26px] flex flex-col p-4 pb-[max(12px,env(safe-area-inset-bottom))] outline-none"
        style={{ background: 'color-mix(in srgb, var(--menu-bg, var(--surface)) 88%, transparent)', backdropFilter: 'blur(30px) saturate(170%)', boxShadow: '-18px 0 44px rgba(31,36,51,.18)' }}>
        <div className={`flex items-center gap-2.5 px-1 pb-3 border-b transition-shadow ${scrolled ? 'border-border shadow-[0_6px_10px_-8px_rgba(31,36,51,.35)]' : 'border-transparent'}`}>
          <h3 className="font-semibold text-lg m-0">{t('title')}</h3>
          {running.length > 0 && (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full text-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_14%,transparent)] inline-flex items-center gap-1">
              <span aria-hidden className="ms text-[13px] animate-spin">progress_activity</span>
              {t('runningBadge', { count: running.length })}
            </span>
          )}
          <button type="button" aria-label={t('close')} onClick={onClose} className="ml-auto w-8 h-8 rounded-lg grid place-items-center text-muted hover:text-ink">
            <span aria-hidden className="ms">close</span>
          </button>
        </div>
        <div onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)} className="flex-1 overflow-y-auto overscroll-contain flex flex-col gap-2.5 pr-0.5 pt-2.5">
          <Section title={t('sections.running')} defaultOpen>
            {loading && !running.length ? <p className="c-sub">{t('loading')}</p> : null}
            {!loading && !running.length ? <p className="c-sub">{t('nothingRunning')}</p> : null}
            {running.map((r) => <RunCard key={r.id} item={r} me={user.username} now={now} defaultOpen />)}
          </Section>
          {scheduled.length > 0 && (
            <Section title={t('sections.scheduled')} count={`${scheduled.length}`}>
              <div className="bg-surface border border-border rounded-2xl px-3 py-1">
                {scheduled.map((j) => <ScheduledRow key={j.key} job={j} tz={tz} now={now} />)}
              </div>
              {isAdmin && (
                <Link to="/ajustes/servidor" onClick={onClose} className="text-[13px] font-semibold px-0.5 mt-1.5 inline-block" style={{ color: 'var(--selected-bg)' }}>
                  {t('configureTasks')}
                </Link>
              )}
            </Section>
          )}
          <Section title={t('sections.history')} count={filter === 'all' ? `${history.length}` : t('history.countOf', { shown: shown.length, total: history.length })} defaultOpen>
            <div className="c-seg self-start mb-1.5" role="group" aria-label={t('filter.aria')}>
              {HIST_FILTERS.map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {t(`filter.${f}`)}
                </button>
              ))}
            </div>
            <div className="bg-surface border border-border rounded-2xl px-3">
              {!shown.length && !loading ? <p className="c-sub py-2">{history.length ? t('history.noResults') : t('history.empty')}</p> : null}
              {shown.map((h) => <HistoryRow key={h.id} item={h} me={user.username} now={now} />)}
              {more && (
                <button type="button" onClick={loadMore} disabled={loadingMore} className="text-[13px] font-semibold my-1.5 disabled:opacity-50" style={{ color: 'var(--selected-bg)' }}>
                  {loadingMore ? t('loading') : t('history.more')}
                </button>
              )}
            </div>
          </Section>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
