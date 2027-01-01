import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { useFormat } from '../../i18n/useFormat';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { fmtBps, fmtBytes } from '../../ui/format';
import { useConfirm, type ConfirmAsk } from '../../ui/kit';
import type { ContainerView } from './types';

/** The server provides the exact message (with the names) when something is left half-done or a port is occupied. */
export const errorMsg = (code: string, detail?: string) =>
  ((code === 'restore_incomplete' || code === 'conflict') && detail) ||
  (i18n.exists(`containers:errors.${code}`) ? i18n.t(`containers:errors.${code}`) : i18n.t('containers:errors.unknown', { code }));

type Tone = 'ok' | 'bad' | 'warn' | 'off';
const TONE: Record<Tone, string> = { ok: 'var(--ok)', bad: 'var(--error)', warn: 'var(--warn)', off: 'var(--muted)' };

/** Did it stop on its own? Error code or out of memory. 0, 143 (docker stop) and 137 without OOM (forced stop) are deliberate stops. */
const stoppedUnexpectedly = (c: ContainerView) => !!c.lastExit && (c.lastExit.oom || ![0, 137, 143].includes(c.lastExit.code));

/**
 * State rule:
 * 🟢 running · 🔴 stopped unexpectedly · ⚪ stopped on purpose · 🟠 restarting · 🟠 not yet checked (health: starting) · 🔴 unhealthy.
 */
export function stateOf(c: ContainerView): { label: string; color: string; tone: Tone } {
  const mk = (key: string, tone: Tone) => ({ label: i18n.t(`containers:state.${key}`), tone, color: TONE[tone] });
  if (c.state === 'restarting') return mk('restarting', 'warn');
  if (c.state === 'paused') return mk('paused', 'off');
  if (c.state === 'dead') return mk('dead', 'bad');
  if (c.state === 'exited') return stoppedUnexpectedly(c) ? mk('exitedUnexpected', 'bad') : mk('exited', 'off');
  if (c.state === 'created') return mk('created', 'off');
  if (c.health === 'unhealthy') return mk('unhealthy', 'bad');
  if (c.health === 'starting') return mk('starting', 'warn');
  return mk('running', 'ok');
}
export const hasProblem = (c: ContainerView) => stateOf(c).tone === 'bad' || stateOf(c).tone === 'warn';
export const isRunning = (c: ContainerView) => c.state === 'running' || c.state === 'restarting';

export function ago(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 3600) return i18n.t('containers:ago.min', { count: Math.round(s / 60) });
  if (s < 86400) return i18n.t('containers:ago.hours', { count: Math.round(s / 3600) });
  return i18n.t('containers:ago.days', { count: Math.round(s / 86400) });
}
/** "2 days" if running; "code 137 · out of memory" if stopped. */
export function lifeOf(c: ContainerView): string {
  if (c.state === 'running' && c.startedAt && c.startedAt > Date.UTC(2015, 0, 1)) return ago(c.startedAt);
  if (c.lastExit && c.state !== 'running') return i18n.t(c.lastExit.oom ? 'containers:life.exitOom' : 'containers:life.exit', { code: c.lastExit.code });
  return '';
}

/** Container links (old data only carries `url`). */
export const linksOf = (c: ContainerView) => c.links ?? (c.url ? [c.url] : []);

/** "Current → Published" summary for the update dialog (versions and, if any, dates). */
export function UpdateSummary({ from, to, fromDate, toDate }: { from?: string | null; to?: string | null; fromDate?: string | null; toDate?: string | null }) {
  const { t } = useTranslation('containers');
  return (
    <div className="flex items-center gap-3">
      <div className="flex-1 min-w-0">
        <div className="mono-label">{t('update.current')}</div>
        <b>{from ?? '—'}</b>
        {fromDate ? <div className="c-sub">{fromDate}</div> : null}
      </div>
      <span aria-hidden className="ms text-muted text-[22px]">arrow_forward</span>
      <div className="flex-1 min-w-0">
        <div className="mono-label">{t('update.published')}</div>
        <b>{to ?? '—'}</b>
        {toDate ? <div className="c-sub">{toDate}</div> : null}
      </div>
    </div>
  );
}

/** Stats only if running (those of a stopped container date from before it stopped). */
export const liveStats = (c: ContainerView) => (isRunning(c) ? c.stats : undefined);
export const cpuOf = (c: ContainerView) => { const s = liveStats(c); return s ? Math.round(s.cpuPercent * 10) / 10 : null; };
export const ramPct = (c: ContainerView) => { const s = liveStats(c); return s && s.memLimit > 0 ? (s.memBytes / s.memLimit) * 100 : null; };

/** Actions on a container with its error message. */
export function useContainerAction() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string>();
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [successAction, setSuccessAction] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: ({ url, method = 'POST', json }: { url: string; method?: string; json?: unknown }) => api(url, { method, json }),
    onSuccess: () => {
      setMsg(undefined);
      if (lastAction) {
        setSuccessAction(lastAction);
        setTimeout(() => setSuccessAction(null), 2500);
      }
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    },
    onError: (e: ApiError) => setMsg(errorMsg(e.code, e.detail)),
  });
  const runAction = (action: string, args: { url: string; method?: string; json?: unknown }) => {
    setLastAction(action);
    m.mutate(args);
  };
  return { run: m.mutate, runAction, pending: m.isPending, lastAction, successAction, msg };
}
export const userPath = (c: Pick<ContainerView, 'name'>) => `/server/containers/${encodeURIComponent(c.name)}`;
export const adminPath = (c: Pick<ContainerView, 'name'>) => `/admin/docker/containers/${encodeURIComponent(c.name)}`;

export function StateDot({ c, withLabel = true }: { c: ContainerView; withLabel?: boolean }) {
  const st = stateOf(c);
  return (
    <span className="inline-flex items-center gap-1.5" style={{ color: withLabel ? undefined : st.color }} title={st.label}>
      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
      {withLabel && st.label}
    </span>
  );
}

/**
 * Service icon: clicking it opens its main link.
 * Blue dot if there is a new version; the admin clicks it to update.
 */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function AppIcon({ c, isAdmin, size = 'md', onUpdate }: { c: ContainerView; isAdmin: boolean; size?: 'sm' | 'md' | 'lg'; onUpdate?: () => void }) {
  const { t } = useTranslation('containers');
  const [broken, setBroken] = useState(false);
  const box = size === 'sm' ? 'w-[38px] h-[38px] p-[5px] rounded-[12px]' : size === 'lg' ? 'w-14 h-14 p-2 rounded-2xl' : 'w-[46px] h-[46px] p-[7px] rounded-[14px]';
  const img = broken ? (
    <span className="w-full h-full grid place-items-center font-semibold text-ink">{c.name[0]?.toUpperCase()}</span>
  ) : (
    <img
      src={c.icon}
      alt=""
      className="w-full h-full object-contain"
      onError={() => setBroken(true)}
      // If it failed before React attached onError (e.g. from the cache), it is also swapped for the letter.
      ref={(el) => {
        if (el?.complete && el.naturalWidth === 0 && typeof el.decode === 'function') el.decode().catch(() => setBroken(true));
      }}
    />
  );
  const cls = `relative shrink-0 ${box} bg-[var(--icon-bg,#fff)] shadow-sm border border-border`;
  const safeUrl = safeHttpUrl(c.url);
  return (
    <span className="relative inline-block shrink-0">
      {safeUrl ? (
        <a href={safeUrl} target="_blank" rel="noreferrer" aria-label={t('icon.open', { name: c.name })} title={t('icon.openTitle', { url: safeUrl })} className={`${cls} block`}>{img}</a>
      ) : (
        <span className={`${cls} block`}>{img}</span>
      )}
      {c.update === 'available' &&
        (isAdmin && onUpdate ? (
          <button type="button" aria-label={t('icon.update')} title={c.updateTo ? t('icon.updateTitleTo', { version: c.updateTo }) : t('icon.updateTitle')} onClick={onUpdate}
            className="absolute -right-1.5 -top-1.5 w-5 h-5 rounded-full bg-selected-bg text-selected-ink border-2 border-white grid place-items-center">
            <span aria-hidden className="ms text-[13px]">upgrade</span>
          </button>
        ) : (
          <span role="img" aria-label={t('icon.available')} title={c.updateTo ? t('icon.availableTo', { version: c.updateTo }) : t('icon.available')}
            className="absolute -right-1.5 -top-1.5 w-5 h-5 rounded-full bg-selected-bg text-selected-ink border-2 border-white grid place-items-center">
            <span aria-hidden className="ms text-[13px]">upgrade</span>
          </span>
        ))}
    </span>
  );
}

export interface ContainerAlert { kind: string; severity: 'warn' | 'bad'; title: string; detail: string }
export interface ContainerHealth { restarts24h: number; restarts7d: number; lastCrashAt?: number | null; alerts: ContainerAlert[] }

/** Restarts in 24 h / 7 days and alerts for each container (refreshed every minute). */
export function useContainerHealth() {
  return useQuery({ queryKey: ['server', 'containers', 'health'], queryFn: () => api<Record<string, ContainerHealth>>('/server/containers/health'), refetchInterval: 60_000 }).data;
}

/** "↻ N": unexpected restarts in the last 24 h (if health is loaded); otherwise, Docker's total. */
export function RestartBadge({ c }: { c: ContainerView }) {
  const { t: tr } = useTranslation('containers');
  const fmt = useFormat();
  const raw = useContainerHealth()?.[c.name];
  const h = raw && typeof raw.restarts24h === 'number' ? raw : undefined;
  const n = h ? h.restarts24h : c.restartCount;
  if (n <= 0) return null;
  const base = h ? tr('restarts.recent', { count: h.restarts24h, days7: h.restarts7d }) : tr('restarts.total', { count: n });
  const t = h?.lastCrashAt ? `${base} · ${tr('restarts.lastCrash', { when: fmt.dateTime(h.lastCrashAt) })}` : base;
  return (
    <span title={t} aria-label={t} className="ml-2 text-[11px] px-1.5 rounded-lg" style={{ background: 'color-mix(in srgb, var(--warn) 18%, transparent)', color: 'var(--warn)' }}>
      ↻ {n}
    </span>
  );
}

const ringColor = (pct: number, base: string) => (pct >= 90 ? 'var(--error)' : pct >= 80 ? '#f08a24' : base);

/** Usage circle (CPU or RAM) with the percentage inside (or the text passed to it). */
export function Ring({ pct, name, base, size = 36, stroke = 4.5, text, textSize }: { pct: number | null; name: string; base: string; size?: number; stroke?: number; text?: string; textSize?: number }) {
  if (pct === null) return <span className="text-muted">—</span>;
  const w = Math.max(0, Math.min(100, pct));
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  return (
    <span className="relative inline-grid place-items-center shrink-0" style={{ width: size, height: size }} role="meter" aria-label={name} aria-valuenow={Math.round(w)} aria-valuemin={0} aria-valuemax={100}>
      <svg width={size} height={size} className="absolute inset-0" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={ringColor(w, base)} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(len * w) / 100} ${len}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <b className="tabular-nums whitespace-nowrap" style={{ fontSize: textSize ?? (size >= 50 ? 13 : 10) }}>{text ?? `${Math.round(w)}%`}</b>
    </span>
  );
}
export const CPU_COLOR = 'var(--accent)';
export const RAM_COLOR = '#7c5cff';
export function CpuRing({ c, size, stroke }: { c: ContainerView; size?: number; stroke?: number }) {
  const { t } = useTranslation('containers');
  return <Ring name={t('ring.cpu')} pct={cpuOf(c)} base={CPU_COLOR} size={size} stroke={stroke} />;
}
export function RamRing({ c, size, stroke, text, textSize }: { c: ContainerView; size?: number; stroke?: number; text?: string; textSize?: number }) {
  const { t } = useTranslation('containers');
  return <Ring name={t('ring.ram')} pct={ramPct(c)} base={RAM_COLOR} size={size} stroke={stroke} text={text} textSize={textSize} />;
}
/** CPU ring, RAM ring with the MB inside and upload/download stacked; all in one row. On mobile rows the network is omitted so the name fits. */
export function MiniRings({ c, net = true }: { c: ContainerView; net?: boolean }) {
  const { t } = useTranslation('containers');
  const st = liveStats(c);
  if (!st) return <span className="text-xs text-muted">{t('noData')}</span>;
  return (
    <span className="flex items-center gap-1.5">
      <CpuRing c={c} size={30} stroke={4} />
      <RamRing c={c} size={44} stroke={4} text={fmtBytes(st.memBytes, 0)} textSize={8} />
      {net && <Net c={c} />}
    </span>
  );
}

/** IP or name of the server at home, used to open the ports. */
export const HostContext = createContext<string | null>(null);
const HTTPS_PORTS = new Set([443, 8443, 9443]);
export function portUrl(host: string, port: number) {
  return `${HTTPS_PORTS.has(port) ? 'https' : 'http'}://${host}:${port}`;
}

/** Ports side by side; each TCP port opens the service. */
export function Ports({ c }: { c: ContainerView }) {
  const host = useContext(HostContext) ?? (typeof location !== 'undefined' ? location.hostname : '');
  if (c.ports.length === 0) return <span className="text-muted text-xs">—</span>;
  return (
    <span className="flex gap-1 flex-wrap">
      {c.ports.map((p) =>
        p.type === 'udp' ? (
          <span key={`${p.public}/udp`} className="port port-udp">{p.public}/udp</span>
        ) : (
          <a key={`${p.public}/tcp`} className="port port-link" href={portUrl(host, p.public)} target="_blank" rel="noreferrer">{p.public}</a>
        ),
      )}
    </span>
  );
}

export function Net({ c, inline = false }: { c: ContainerView; inline?: boolean }) {
  const st = liveStats(c);
  if (!st) return <span className="text-muted">—</span>;
  if (inline) return <span className="c-net !text-[11px] !leading-normal whitespace-nowrap">↓ {fmtBps(st.rxBps)} · ↑ {fmtBps(st.txBps)}</span>;
  return (
    <span className="c-net whitespace-nowrap flex flex-col">
      <span>↓ {fmtBps(st.rxBps)}</span>
      <span>↑ {fmtBps(st.txBps)}</span>
    </span>
  );
}

const iconBtn = 'c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2';

/** Restart / Stop, Start or Resume as icons. */
export function QuickActions({ c, run, isAdmin, className = '' }: { c: ContainerView; run: (v: { url: string }) => void; isAdmin: boolean; className?: string }) {
  const { t } = useTranslation('containers');
  const { ask, dlg } = useConfirm();
  if (c.isSelf) return <span className={`text-xs text-muted ${className}`}>{t('quick.self')}</span>;
  return (
    <>
      <span className={`flex items-center gap-0.5 ${className}`}>
        {c.state === 'paused' ? (
          isAdmin && <button type="button" aria-label={t('quick.resume')} title={t('quick.resume')} className={iconBtn} onClick={() => run({ url: `${adminPath(c)}/unpause` })}><span aria-hidden className="ms text-[19px]">play_circle</span></button>
        ) : isRunning(c) ? (
          <>
            <button type="button" aria-label={t('quick.restart')} title={t('quick.restart')} className={iconBtn} onClick={() => run({ url: `${userPath(c)}/restart` })}><span aria-hidden className="ms text-[19px]">restart_alt</span></button>
            <button type="button" aria-label={t('quick.stop')} title={t('quick.stop')} className={iconBtn} onClick={() => ask({ title: t('quick.stopTitle', { name: c.name }), confirmLabel: t('quick.stop'), run: () => run({ url: `${userPath(c)}/stop` }) })}><span aria-hidden className="ms text-[19px]">stop</span></button>
          </>
        ) : (
          <button type="button" aria-label={t('quick.start')} title={t('quick.start')} className={iconBtn} onClick={() => run({ url: `${userPath(c)}/start` })}><span aria-hidden className="ms text-[19px]">play_arrow</span></button>
        )}
      </span>
      {dlg}
    </>
  );
}

export const detailHref = (c: Pick<ContainerView, 'name'>, tab?: string) => `/docker/contenedores/${encodeURIComponent(c.name)}${tab ? `?tab=${tab}` : ''}`;

type Run = (v: { url: string; method?: string; json?: unknown }) => void;

/** Dialog to delete: the name must be typed; option to delete its anonymous volumes. */
export function DeleteDialog({ c, onClose, onDone }: { c: ContainerView; onClose: () => void; onDone?: () => void }) {
  const { t } = useTranslation('containers');
  const act = useContainerAction();
  const [typed, setTyped] = useState('');
  const [volumes, setVolumes] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const go = () => {
    act.run({ url: `${adminPath(c)}?force=1${volumes ? '&volumes=1' : ''}`, method: 'DELETE' });
    onDone?.();
    onClose();
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('delete.aria', { name: c.name })} onClick={(e) => e.stopPropagation()} className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-md flex flex-col gap-3 shadow-xl" style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}>
        <h3 className="font-semibold text-lg text-ink">{t('delete.title', { name: c.name })}</h3>
        <p className="text-sm text-muted">{t('delete.note')}</p>
        <label className="flex flex-col gap-1.5 text-sm">
          {t('delete.typeName')}
          <input aria-label={t('delete.typeName')} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={c.name} className="h-10 rounded-xl bg-surface-2 border border-border px-3 font-mono text-ink" autoFocus />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={volumes} onChange={(e) => setVolumes(e.target.checked)} aria-label={t('delete.volumes')} />
          {t('delete.volumes')}
        </label>
        <div className="flex gap-2 justify-end mt-1">
          <button type="button" className="kit-btn h-9 px-4 rounded-full bg-surface-2 text-ink text-sm font-semibold" onClick={onClose}>{t('delete.cancel')}</button>
          <button type="button" disabled={typed !== c.name} onClick={go} className="kit-btn h-9 px-4 rounded-full font-semibold disabled:opacity-40 text-sm" style={{ background: 'var(--error)', color: '#ffffff' }}>{t('delete.confirm')}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * "⋯" menu: on desktop, a dropdown next to the button; on mobile, a sheet that slides up from the bottom.
 * Family members only see View page, Open the web and Logs.
 */
export function ContainerMenu({ c, isAdmin, run, onClose, onDelete, onAsk, anchor }: { c: ContainerView; isAdmin: boolean; run: Run; onClose: () => void; onDelete: () => void; onAsk: (a: ConfirmAsk) => void; anchor?: DOMRect | null }) {
  const { t } = useTranslation('containers');
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({});
  useEffect(() => {
    // The "⋯" button itself closes it with its click (otherwise it would close and reopen).
    const out = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('[aria-haspopup="menu"]') && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const timer = setTimeout(() => document.addEventListener('mousedown', out));
    document.addEventListener('keydown', esc);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', out);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  // On desktop it is placed next to the button (upwards if it does not fit below); on mobile it is a bottom sheet.
  useEffect(() => {
    const place = () => {
      if (!anchor || window.innerWidth < 768) return setPos({});
      const h = ref.current?.offsetHeight ?? 320;
      const below = anchor.bottom + 6 + h <= window.innerHeight;
      setPos({ right: Math.max(8, window.innerWidth - anchor.right), ...(below ? { top: anchor.bottom + 6 } : { bottom: window.innerHeight - anchor.top + 6 }) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  const item = 'c-menu-item w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-left hover:bg-[color-mix(in_srgb,var(--selected-bg)_10%,transparent)]';
  const ic = (n: string) => <span aria-hidden className="ms text-[18px]">{n}</span>;
  const doRun = (url: string) => () => {
    run({ url });
    onClose();
  };
  const own = !c.isSelf;
  const menu = (
    <>
      <div className="fixed inset-0 z-40 bg-black/20 md:hidden" aria-hidden onClick={onClose} />
      <div ref={ref} role="menu" aria-label={t('menu.aria', { name: c.name })} style={pos}
        className="menu-pop fixed z-50 left-2 right-2 bottom-2 md:left-auto md:bottom-auto md:w-64 rounded-[22px] md:rounded-2xl p-1.5 shadow-2xl border border-border">
        <div className="md:hidden w-10 h-1.5 rounded-full bg-[var(--track)] mx-auto my-2" />
        <div className="md:hidden px-3 pb-1 font-semibold">{c.name}</div>
        <Link role="menuitem" to={detailHref(c)} className={item} onClick={onClose}>{ic('info')}{t('menu.viewPage')}</Link>
        {safeHttpUrl(c.url) && <a role="menuitem" href={safeHttpUrl(c.url)!} target="_blank" rel="noreferrer" className={item} onClick={onClose}>{ic('open_in_new')}{t('menu.openWeb')}</a>}
        <hr className="my-1 border-border" />
        <Link role="menuitem" to={detailHref(c, 'logs')} className={item} onClick={onClose}>{ic('article')}{t('menu.logs')}</Link>
        {isAdmin && <Link role="menuitem" to={detailHref(c, 'terminal')} className={item} onClick={onClose}>{ic('terminal')}{t('menu.terminal')}</Link>}
        {c.isSelf && isAdmin && (
          <>
            <hr className="my-1 border-border" />
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                onClose();
                onAsk({
                  title: t('detail.selfUpdate.restartTitle'),
                  message: t('detail.selfUpdate.restartMessage'),
                  confirmLabel: t('detail.selfUpdate.restart'),
                  run: () => run({ url: '/admin/self-update/restart' }),
                });
              }}
            >
              {ic('restart_alt')}
              {t('detail.selfUpdate.restart')}
            </button>
          </>
        )}
        {/* Separator only if there is something below: power actions (own container and not paused) or the admin block. */}
        {own && (isAdmin || c.state !== 'paused') && <hr className="my-1 border-border" />}
        {!c.isSelf && c.state !== 'paused' && (isRunning(c) ? (
          <>
            <button type="button" role="menuitem" className={item} onClick={doRun(`${userPath(c)}/restart`)}>{ic('restart_alt')}{t('menu.restart')}</button>
            <button type="button" role="menuitem" className={item} onClick={() => { onClose(); onAsk({ title: t('menu.stopTitle', { name: c.name }), confirmLabel: t('menu.stop'), run: doRun(`${userPath(c)}/stop`) }); }}>{ic('stop')}{t('menu.stop')}</button>
          </>
        ) : (
          <button type="button" role="menuitem" className={item} onClick={doRun(`${userPath(c)}/start`)}>{ic('play_arrow')}{t('menu.start')}</button>
        ))}
        {isAdmin && own && (
          <>
            {c.state === 'paused' ? (
              <button type="button" role="menuitem" className={item} onClick={doRun(`${adminPath(c)}/unpause`)}>{ic('play_circle')}{t('menu.resume')}</button>
            ) : (
              isRunning(c) && <button type="button" role="menuitem" className={item} onClick={doRun(`${adminPath(c)}/pause`)}>{ic('pause')}{t('menu.pause')}</button>
            )}
            {(isRunning(c) || c.state === 'paused') && (
              <button type="button" role="menuitem" className={item} onClick={() => { onClose(); onAsk({ title: t('menu.forceTitle', { name: c.name }), message: t('menu.forceMessage'), confirmLabel: t('menu.forceStop'), danger: true, run: doRun(`${adminPath(c)}/kill`) }); }}>{ic('power_settings_new')}{t('menu.forceStop')}</button>
            )}
            {c.status === 'new' && (
              <button type="button" role="menuitem" className={item} onClick={() => { run({ url: `${adminPath(c)}/meta`, method: 'PATCH', json: { status: 'visible' } }); onClose(); }}>
                {ic('playlist_add_check')}{t('menu.addToList')}
              </button>
            )}
            <button type="button" role="menuitem" className={item} onClick={() => { run({ url: `${adminPath(c)}/meta`, method: 'PATCH', json: { status: c.status === 'hidden' ? 'visible' : 'hidden' } }); onClose(); }}>
              {ic(c.status === 'hidden' ? 'visibility' : 'visibility_off')}{c.status === 'hidden' ? t('menu.show') : t('menu.hide')}
            </button>
            <hr className="my-1 border-border" />
            <button type="button" role="menuitem" className={`${item} !text-error`} onClick={() => { onClose(); onDelete(); }}>
              <span aria-hidden className="ms text-[18px]">delete</span>{t('menu.delete')}
            </button>
          </>
        )}
      </div>
    </>
  );
  return typeof document === 'undefined' ? menu : createPortal(menu, document.body);
}

/** "⋯" button with its menu and the delete dialog. */
export function MoreButton({ c, isAdmin, run, className = '' }: { c: ContainerView; isAdmin: boolean; run: Run; className?: string }) {
  const { t } = useTranslation('containers');
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [del, setDel] = useState(false);
  const { ask, dlg } = useConfirm();
  return (
    <span className={`relative ${className}`}>
      <button type="button" aria-label={t('menu.more')} aria-haspopup="menu" aria-expanded={open} onClick={(e) => { setAnchor(e.currentTarget.getBoundingClientRect()); setOpen((o) => !o); }}
        className={`w-8 h-8 rounded-[10px] grid place-items-center ${open ? 'bg-selected-bg text-selected-ink' : 'c-act hover:bg-surface-2'}`}>
        <span aria-hidden className="hidden md:inline"><span className="ms text-[19px]">more_horiz</span></span>
        <span aria-hidden className="md:hidden"><span className="ms text-[19px]">more_vert</span></span>
      </button>
      {open && <ContainerMenu c={c} isAdmin={isAdmin} run={run} anchor={anchor} onClose={() => setOpen(false)} onDelete={() => setDel(true)} onAsk={ask} />}
      {del && createPortal(<DeleteDialog c={c} onClose={() => setDel(false)} />, document.body)}
      {dlg}
    </span>
  );
}
