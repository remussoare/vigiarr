import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { Button, Card, useConfirm } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';
import { useUiDefaults } from '../../ui/uiDefaults';
import { prefetchRoute, prefetchRouteData } from '../../routes-preload';
import { useContainers } from './useServer';
import { ContainerAlerts } from './ContainerAlerts';
import type { ContainerView } from './types';
import { AppIcon, CpuRing, HostContext, MiniRings, MoreButton, Net, Ports, QuickActions, RamRing, RestartBadge, StateDot, UpdateSummary, adminPath, cpuOf, detailHref, errorMsg, hasProblem, isRunning, lifeOf, liveStats, stateOf, useContainerAction } from './ContainerBits';

export { errorMsg, hasProblem, stateOf };

export type ContainersViewMode = 'baldosas' | 'tarjetas' | 'filas';
const VIEWS: { id: ContainersViewMode; labelKey: string; icon: string }[] = [
  { id: 'baldosas', labelKey: 'list.views.tiles', icon: 'grid_view' },
  { id: 'tarjetas', labelKey: 'list.views.cards', icon: 'view_agenda' },
  { id: 'filas', labelKey: 'list.views.rows', icon: 'table_rows' },
];
/** Internal value for containers without a stack (shown translated). */
const NO_STACK = 'sin stack';

/** Preference remembered per user in this browser (view, grouping…). */
function usePref<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T | null>(() => {
    try {
      const saved = localStorage.getItem(key);
      return allowed.includes(saved as T) ? (saved as T) : null;
    } catch {
      return null;
    }
  });
  return [
    v ?? fallback,
    (next) => {
      setV(next);
      try {
        localStorage.setItem(key, next);
      } catch {
        /* no storage: this session only */
      }
    },
  ];
}

/** What the three views have in common: actions, update from the icon and the "new"/"hidden" state. */
function useItem(c: ContainerView, _isAdmin: boolean) {
  const { t } = useTranslation('containers');
  const act = useContainerAction();
  const { ask, dlg } = useConfirm();
  const update = () => ask({ title: t('list.updateTitle', { name: c.name }), message: <UpdateSummary from={c.updateFrom} to={c.updateTo} />, confirmLabel: t('list.updateConfirm'), run: () => act.run({ url: `${adminPath(c)}/update` }) });
  // New and hidden ones use the normal actions; "Add to the list" and "Show/Hide" go in the "⋯" menu.
  const status = (
    <>
      {act.pending && <span className="text-xs text-muted">{t('list.moment')}</span>}
      {act.msg && <span role="alert" className="text-xs text-error">{act.msg}</span>}
    </>
  );
  return { act, update, status, dlg };
}

function NameLink({ c }: { c: ContainerView }) {
  const { t } = useTranslation('containers');
  const qc = useQueryClient();
  const href = detailHref(c);
  const warm = () => {
    prefetchRoute(href);
    prefetchRouteData(qc, href, false);
  };
  return (
    <>
      <Link to={href} onMouseEnter={warm} onFocus={warm} className="name-link c-name truncate">
        {c.name}
      </Link>
      {c.status === 'hidden' && <span role="img" aria-label={t('list.hidden')} title={t('list.hiddenTitle')} className="ms text-[16px] text-muted ml-1.5 shrink-0">visibility_off</span>}
      {c.status === 'new' && <span className="d-chip d-chip-run ml-2 !text-[10.5px] !py-0.5">{t('list.new')}</span>}
      {c.update === 'available' && c.updateTo && <span className="d-chip d-chip-run ml-2 !text-[10.5px] !py-0.5" title={t('list.newVersion', { version: c.updateTo })}>→ {c.updateTo}</span>}
    </>
  );
}
const StateLine = ({ c }: { c: ContainerView }) => (
  <div className="c-sub truncate" title={c.createdAt ? new Date(c.createdAt).toLocaleString() : undefined}>
    <StateDot c={c} />{lifeOf(c) ? ` · ${lifeOf(c)}` : ''}
  </div>
);

function tilePath(w: number, h: number, r = 20, notchW = 54, notchH = 22): string {
  const x1 = Math.max(r, w - notchW - 14);
  const x2 = Math.min(w - r, w - notchW + 10);
  const x3 = w - r;
  return `M ${r} 0 L ${x1} 0 C ${x1 + 10} 0, ${x2 - 10} ${notchH}, ${x2} ${notchH} L ${x3} ${notchH} A ${r} ${r} 0 0 1 ${w} ${notchH + r} L ${w} ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} L ${r} ${h} A ${r} ${r} 0 0 1 0 ${h - r} L 0 ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;
}

function Tile({ c, isAdmin }: { c: ContainerView; isAdmin: boolean }) {
  const it = useItem(c, isAdmin);
  const ref = useRef<HTMLElement>(null);
  const [dim, setDim] = useState({ w: 180, h: 160 });

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) {
        const w = Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? el.offsetWidth ?? 180);
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight ?? 160);
        if (w > 0 && h > 0) setDim({ w, h });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <section ref={ref} aria-label={c.name} className="tile item rounded-[20px] p-3 flex flex-col gap-0.5 min-w-0 relative">
      <svg className="tile-shape" viewBox={`0 0 ${dim.w} ${dim.h}`} preserveAspectRatio="none" aria-hidden="true">
        <path d={tilePath(dim.w, dim.h)} />
      </svg>
      <MoreButton c={c} isAdmin={isAdmin} run={it.act.run} className="tile-notch-more" />
      <div className="flex items-start justify-between mb-1.5 relative z-10">
        <AppIcon c={c} isAdmin={isAdmin} onUpdate={c.isSelf ? undefined : it.update} />
        <span className="tile-dot pt-1 mr-12"><StateDot c={c} withLabel={false} /></span>
      </div>
      <div className="flex items-center min-w-0 relative z-10"><NameLink c={c} /><RestartBadge c={c} /></div>
      <div className="c-sub !text-[11px] truncate relative z-10" title={c.createdAt ? new Date(c.createdAt).toLocaleString() : undefined}>
        {lifeOf(c) || stateOf(c).label}
      </div>
      <div className="mt-2.5 min-h-[44px] flex items-center relative z-10"><MiniRings c={c} /></div>
      {it.status}
      {it.dlg}
    </section>
  );
}

function CardItem({ c, isAdmin }: { c: ContainerView; isAdmin: boolean }) {
  const it = useItem(c, isAdmin);
  const st = liveStats(c);
  return (
    <section aria-label={c.name} className="item rounded-[18px] px-3 py-2.5 flex flex-col gap-1.5 min-w-0">
      <div className="flex items-center gap-3 min-w-0">
        <AppIcon c={c} isAdmin={isAdmin} onUpdate={c.isSelf ? undefined : it.update} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center min-w-0"><NameLink c={c} /><RestartBadge c={c} /></div>
          <div className="c-sub truncate flex items-center" title={c.createdAt ? new Date(c.createdAt).toLocaleString() : undefined}>
            <StateDot c={c} withLabel={false} />
            {lifeOf(c) && <span className="ml-1.5">{lifeOf(c)}</span>}
          </div>
        </div>
        <span className="shrink-0 text-xs text-muted tabular-nums">{st ? `${cpuOf(c)} % · ${fmtBytes(st.memBytes, 0)}` : ''}</span>
        <MoreButton c={c} isAdmin={isAdmin} run={it.act.run} />
      </div>
      <div className="pl-14"><Ports c={c} /></div>
      {it.status}
      {it.dlg}
    </section>
  );
}

const ROW_GRID = 'grid grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] xl:grid-cols-[40px_minmax(120px,1.25fr)_minmax(96px,118px)_minmax(96px,1fr)_100px_68px_100px_92px_108px] gap-x-2.5 items-center';

type SortKey = 'name' | 'stack' | 'ports' | 'ip' | 'cpu' | 'ram' | 'net';
type SortDir = 'asc' | 'desc';

const SORT_KEYS: readonly SortKey[] = ['name', 'stack', 'ports', 'ip', 'cpu', 'ram', 'net'];
const SORT_DIRS: readonly SortDir[] = ['asc', 'desc'];

function ipToNum(ip?: string | null): number | null {
  if (!ip) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function firstPort(c: ContainerView): number | null {
  if (!c.ports.length) return null;
  return Math.min(...c.ports.map((p) => p.public || p.private));
}

function sortContainers(list: ContainerView[], key: SortKey, dir: SortDir): ContainerView[] {
  const mult = dir === 'asc' ? 1 : -1;
  const cmpNullable = <T,>(va: T | null, vb: T | null, cmp: (a: T, b: T) => number): number => {
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return cmp(va, vb) * mult;
  };
  return [...list].sort((a, b) => {
    let diff = 0;
    switch (key) {
      case 'name':
        diff = a.name.localeCompare(b.name) * mult;
        break;
      case 'stack':
        diff = cmpNullable(a.stack, b.stack, (x, y) => x.localeCompare(y));
        break;
      case 'ports':
        diff = cmpNullable(firstPort(a), firstPort(b), (x, y) => x - y);
        break;
      case 'ip':
        diff = cmpNullable(ipToNum(a.ip), ipToNum(b.ip), (x, y) => x - y);
        break;
      case 'cpu': {
        const sa = liveStats(a);
        const sb = liveStats(b);
        diff = cmpNullable(sa ? cpuOf(a) : null, sb ? cpuOf(b) : null, (x, y) => x - y);
        break;
      }
      case 'ram': {
        const sa = liveStats(a);
        const sb = liveStats(b);
        diff = cmpNullable(sa ? sa.memBytes : null, sb ? sb.memBytes : null, (x, y) => x - y);
        break;
      }
      case 'net': {
        const sa = liveStats(a);
        const sb = liveStats(b);
        diff = cmpNullable(sa ? sa.rxBps + sa.txBps : null, sb ? sb.rxBps + sb.txBps : null, (x, y) => x - y);
        break;
      }
    }
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

function RowItem({ c, isAdmin }: { c: ContainerView; isAdmin: boolean }) {
  const it = useItem(c, isAdmin);
  const st = liveStats(c);
  return (
    <section aria-label={c.name} className={`${ROW_GRID} item rounded-2xl px-2.5 py-2 mb-1.5`}>
      <AppIcon c={c} isAdmin={isAdmin} size="sm" onUpdate={c.isSelf ? undefined : it.update} />
      <div className="min-w-0">
        <div className="flex items-center min-w-0"><NameLink c={c} /><RestartBadge c={c} /></div>
        <div className="flex items-center justify-between gap-2 min-w-0">
          <StateLine c={c} />
          {st && <span className="sm:hidden shrink-0 font-mono text-[11px] text-muted tabular-nums">{cpuOf(c)}% · {fmtBytes(st.memBytes, 0)}</span>}
        </div>
        {it.status}
      </div>
      <div className="hidden xl:block min-w-0">
        <span className="c-stack inline-block max-w-full truncate align-middle" title={c.stack ?? undefined}>{c.stack ?? '—'}</span>
      </div>
      <div className="hidden xl:block min-w-0"><Ports c={c} /></div>
      <div className="hidden xl:block truncate font-mono text-[12px] text-[var(--ink-2)]" title={c.ip ?? undefined}>{c.ip ?? '—'}</div>
      <div className="hidden xl:block">{st ? <CpuRing c={c} /> : <span className="text-muted">—</span>}</div>
      <div className="hidden xl:flex items-center gap-2">{st ? <><RamRing c={c} /><span className="c-sub tabular-nums">{fmtBytes(st.memBytes, 0)}</span></> : <span className="text-muted">—</span>}</div>
      <div className="hidden xl:block"><Net c={c} /></div>
      <div className="hidden sm:block xl:hidden"><MiniRings c={c} net={false} /></div>
      <div className="justify-self-end flex items-center">
        <QuickActions c={c} run={it.act.run} isAdmin={isAdmin} className="hidden xl:flex" />
        <MoreButton c={c} isAdmin={isAdmin} run={it.act.run} />
      </div>
      {it.dlg}
    </section>
  );
}

function Group({
  items,
  view,
  isAdmin,
  sortKey,
  sortDir,
  onSort,
}: {
  items: ContainerView[];
  view: ContainersViewMode;
  isAdmin: boolean;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (k: SortKey) => void;
}) {
  const { t } = useTranslation('containers');
  if (view === 'baldosas') return <div className="grid gap-2.5 grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))]">{items.map((c) => <Tile key={c.id} c={c} isAdmin={isAdmin} />)}</div>;
  if (view === 'tarjetas') return <div className="grid gap-2.5 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(310px,1fr))]">{items.map((c) => <CardItem key={c.id} c={c} isAdmin={isAdmin} />)}</div>;
  const cols: { key: SortKey; label: string }[] = [
    { key: 'name', label: t('list.cols.container') },
    { key: 'stack', label: t('list.cols.stack') },
    { key: 'ports', label: t('list.cols.ports') },
    { key: 'ip', label: 'IP' },
    { key: 'cpu', label: 'CPU' },
    { key: 'ram', label: 'RAM' },
    { key: 'net', label: t('list.cols.network') },
  ];
  return (
    <div>
      <div className={`${ROW_GRID} hidden xl:grid c-head px-2.5 pb-1.5`}>
        <span />
        {cols.map((col) => {
          const active = sortKey === col.key;
          return (
            <button
              key={col.key}
              type="button"
              onClick={() => onSort(col.key)}
              aria-pressed={active}
              className={`inline-flex items-center gap-0.5 text-left uppercase tracking-wider bg-transparent border-0 p-0 cursor-pointer transition-colors hover:text-ink ${active ? 'text-ink font-semibold' : 'text-inherit'}`}
            >
              <span>{col.label}</span>
              {active && (
                <span aria-hidden className="ms !text-[14px]">
                  {sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                </span>
              )}
            </button>
          );
        })}
        <span />
      </div>
      {items.map((c) => <RowItem key={c.id} c={c} isAdmin={isAdmin} />)}
    </div>
  );
}

type FilterKey = 'grouped' | 'onlyProblems' | 'onlyStopped' | 'onlyUpdates' | 'showHidden';

/** Filter dropdown option: icon, text, number and a switch. */
function FilterRow({ label, icon, count, warn, checked, onChange }: { label: string; icon: string; count?: number; warn?: boolean; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="c-menu-item c-tog-row w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer hover:bg-[color-mix(in_srgb,var(--selected-bg)_10%,transparent)] relative">
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span aria-hidden className="ms text-[18px]">{icon}</span>
      <span className="flex-1">{label}</span>
      {count !== undefined && count > 0 && <span className={`text-xs px-1.5 rounded-md ${warn ? 'c-chip-warn' : 'bg-[var(--track)]'}`}>{count}</span>}
      <span aria-hidden className="c-sw" />
    </label>
  );
}

/** "Filters" button with a dropdown: group by stack, only with problems, only stopped, with a new version and hidden. */
function Filters({ problems, stopped, updates, hidden, isAdmin, values, set, onCheckUpdates, checking, updateResult }: { problems: number; stopped: number; updates: number; hidden: number; isAdmin: boolean; values: Record<FilterKey, boolean>; set: Record<FilterKey, (v: boolean) => void>; onCheckUpdates: () => void; checking: boolean; updateResult?: string }) {
  const { t } = useTranslation('containers');
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = Object.values(values).filter(Boolean).length;
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
    };
    place();
    const out = (e: MouseEvent) => !panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', out);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', place);
    };
  }, [open]);
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`c-chip ${active ? '!bg-selected-bg !text-selected-ink' : ''}`}>
        <span aria-hidden className="ms">tune</span>
        {t('list.filters.title')}
        {active > 0 && <span className="text-xs font-bold">· {active}</span>}
        {problems > 0 && <span className="c-chip-warn text-xs font-semibold px-1.5 rounded-md" title={t('list.filters.problemsTitle', { count: problems })}>⚠ {problems}</span>}
        <span aria-hidden className="ms !text-[18px]">expand_more</span>
      </button>
      {open &&
        createPortal(
          <div ref={panel} role="group" aria-label={t('list.filters.title')} style={pos} className="menu-pop fixed z-50 w-72 max-w-[calc(100vw-16px)] rounded-2xl p-1.5 shadow-2xl border border-border">
            <FilterRow label={t('list.filters.group')} icon="account_tree" checked={values.grouped} onChange={set.grouped} />
            <hr className="my-1 border-border" />
            <FilterRow label={t('list.filters.onlyProblems')} icon="warning" count={problems} warn checked={values.onlyProblems} onChange={set.onlyProblems} />
            <FilterRow label={t('list.filters.onlyStopped')} icon="stop_circle" count={stopped} checked={values.onlyStopped} onChange={set.onlyStopped} />
            <FilterRow label={t('list.filters.onlyUpdates')} icon="upgrade" count={updates} checked={values.onlyUpdates} onChange={set.onlyUpdates} />
            {isAdmin && <FilterRow label={t('list.filters.showHidden')} icon="visibility" count={hidden} checked={values.showHidden} onChange={set.showHidden} />}
            {isAdmin && (
              <>
                <hr className="my-1 border-border" />
                <button type="button" disabled={checking} onClick={onCheckUpdates}
                  className="c-menu-item w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer hover:bg-[color-mix(in_srgb,var(--selected-bg)_10%,transparent)] disabled:opacity-60">
                  <span aria-hidden className={`ms text-[18px] ${checking ? 'animate-spin' : ''}`}>{checking ? 'progress_activity' : 'sync'}</span>
                  <span className="flex-1 text-left">{checking ? t('list.filters.checking') : t('list.filters.checkUpdates')}</span>
                </button>
                {updateResult && <div className="c-sub px-2.5 pb-1">{updateResult}</div>}
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

export function groupByStack(list: ContainerView[]): [string, ContainerView[]][] {
  const map = new Map<string, ContainerView[]>();
  for (const c of list) map.set(c.stack ?? NO_STACK, [...(map.get(c.stack ?? NO_STACK) ?? []), c]);
  return [...map.entries()].sort(([a], [b]) => (a === NO_STACK ? 1 : b === NO_STACK ? -1 : a.localeCompare(b)));
}

export function Containers({ isAdmin, userKey = 'yo' }: { isAdmin: boolean; userKey?: string }) {
  const { t } = useTranslation('containers');
  const q = useContainers(isAdmin);
  const defaults = useUiDefaults();
  const [view, setView] = usePref<ContainersViewMode>(`vigiarr.contenedores.vista.${userKey}`, ['baldosas', 'tarjetas', 'filas'], defaults?.defaultContainersView ?? 'filas');
  const [grouped, setGrouped] = usePref(`vigiarr.contenedores.agrupar.${userKey}`, ['si', 'no'], 'no');
  const [sortKey, setSortKey] = usePref<SortKey>(`vigiarr.contenedores.orden.${userKey}`, SORT_KEYS, 'name');
  const [sortDir, setSortDir] = usePref<SortDir>(`vigiarr.contenedores.ordenDir.${userKey}`, SORT_DIRS, 'asc');
  const handleSort = (next: SortKey) => {
    if (sortKey === next) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(next);
      setSortDir(next === 'cpu' || next === 'ram' || next === 'net' ? 'desc' : 'asc');
    }
  };
  const [onlyProblemsPref, setOnlyProblemsPref] = usePref(`vigiarr.contenedores.problemas.${userKey}`, ['si', 'no'], 'no');
  const [onlyStoppedPref, setOnlyStoppedPref] = usePref(`vigiarr.contenedores.parados.${userKey}`, ['si', 'no'], 'no');
  const [onlyUpdatesPref, setOnlyUpdatesPref] = usePref(`vigiarr.contenedores.actualizaciones.${userKey}`, ['si', 'no'], 'no');
  const [showHiddenPref, setShowHiddenPref] = usePref(`vigiarr.contenedores.ocultos.${userKey}`, ['si', 'no'], 'no');
  const onlyProblems = onlyProblemsPref === 'si';
  const onlyStopped = onlyStoppedPref === 'si';
  const onlyUpdates = onlyUpdatesPref === 'si';
  const showHidden = showHiddenPref === 'si';
  const setOnlyProblems = (v: boolean) => setOnlyProblemsPref(v ? 'si' : 'no');
  const setOnlyStopped = (v: boolean) => setOnlyStoppedPref(v ? 'si' : 'no');
  const setOnlyUpdates = (v: boolean) => setOnlyUpdatesPref(v ? 'si' : 'no');
  const setShowHidden = (v: boolean) => setShowHiddenPref(v ? 'si' : 'no');
  const [search, setSearchState] = useState(() => {
    try {
      return localStorage.getItem(`vigiarr.contenedores.buscar.${userKey}`) ?? '';
    } catch {
      return '';
    }
  });
  const setSearch = (v: string) => {
    setSearchState(v);
    try {
      if (v) localStorage.setItem(`vigiarr.contenedores.buscar.${userKey}`, v);
      else localStorage.removeItem(`vigiarr.contenedores.buscar.${userKey}`);
    } catch {
      /* ignore */
    }
  };
  const [stackMsg, setStackMsg] = useState<Record<string, string>>({});
  const every = q.data?.available ? q.data.containers : [];
  const hidden = every.filter((c) => c.status === 'hidden').length;
  const all = every.filter((c) => c.status !== 'hidden' || (isAdmin && showHidden));
  const visible = useMemo(
    () =>
      all.filter(
        (c) =>
          (!onlyProblems || hasProblem(c)) &&
          (!onlyStopped || !isRunning(c)) &&
          (!onlyUpdates || c.update === 'available') &&
          (!search || c.name.toLowerCase().includes(search.toLowerCase()) || c.image.toLowerCase().includes(search.toLowerCase())),
      ),
    [all, onlyProblems, onlyStopped, onlyUpdates, search],
  );
  const qc = useQueryClient();
  const { ask: askStack, dlg: dlgStack } = useConfirm();
  const [updateMsg, setUpdateMsg] = useState<string>();
  const checkUpdates = useMutation({
    mutationFn: () => api<{ image: string; status: string; checkedAt: number }[]>('/admin/docker/updates/check', { method: 'POST' }),
    onSuccess: (list) => {
      const n = list.filter((u) => u.status === 'available').length;
      setUpdateMsg(n > 0 ? t('list.updatesFound', { count: n }) : t('list.allUpToDate'));
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    },
    onError: (e: ApiError) => setUpdateMsg(errorMsg(e.code)),
  });

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteVolumes, setDeleteVolumes] = useState(true);
  const [deleteDataFolder, setDeleteDataFolder] = useState(true);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletePending) setDeleteTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteTarget, deletePending]);

  if (!q.data && q.isError) return <Card><div className="font-semibold">{t('list.loadError.title')}</div><p className="text-sm text-muted">{t('list.loadError.note')}</p></Card>;
  if (q.data && !q.data.available) return <Card><div className="font-semibold">{t('list.dockerUnavailable')}</div><p className="text-sm text-muted">{q.data.reason}</p></Card>;
  const fresh = all.filter((c) => c.status === 'new');
  const rest = visible;
  const groups: [string | null, ContainerView[]][] =
    grouped === 'si'
      ? groupByStack(rest).map(([s, list]) => [s, sortContainers(list, sortKey, sortDir)])
      : [[null, sortContainers(rest, sortKey, sortDir)]];
  const problems = all.filter(hasProblem).length;
  const stopped = all.filter((c) => !isRunning(c)).length;
  const updates = all.filter((c) => c.update === 'available').length;

  async function addAllNew() {
    await Promise.allSettled(fresh.map((c) => api(`${adminPath(c)}/meta`, { method: 'PATCH', json: { status: 'visible' } })));
    qc.invalidateQueries({ queryKey: ['server', 'containers'] });
  }

  function restartStack(stack: string) {
    askStack({ title: t('list.restartStackTitle', { stack }), confirmLabel: t('list.restart'), run: () => void doRestartStack(stack) });
  }
  async function doRestartStack(stack: string) {
    setStackMsg((m) => ({ ...m, [stack]: t('list.restarting') }));
    try {
      await api(`/server/stacks/${encodeURIComponent(stack)}/restart`, { method: 'POST' });
      setStackMsg((m) => ({ ...m, [stack]: '' }));
    } catch (e) {
      setStackMsg((m) => ({ ...m, [stack]: errorMsg((e as ApiError).code, (e as ApiError).detail) }));
    }
    qc.invalidateQueries({ queryKey: ['server', 'containers'] });
  }

  function openDeleteStack(stack: string) {
    setDeleteTarget(stack);
    setDeleteConfirm('');
    setDeleteVolumes(true);
    setDeleteDataFolder(true);
    setDeleteError(null);
  }

  async function confirmDeleteStack() {
    if (!deleteTarget || deleteConfirm !== deleteTarget || deletePending) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await api(`/admin/docker/stacks/${encodeURIComponent(deleteTarget)}`, {
        method: 'DELETE',
        json: {
          confirm: deleteConfirm,
          deleteVolumes,
          deleteDataFolder,
        },
      });
      setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
    } catch (e) {
      const err = e as ApiError;
      setDeleteError(errorMsg(err.code, err.detail));
    } finally {
      setDeletePending(false);
    }
  }

  const running = all.filter(isRunning).length;
  return (
    <HostContext.Provider value={q.data?.available ? (q.data.host ?? null) : null}>
    <div className="flex flex-col gap-4">
      <div className="c-sub -mt-1">{[t('list.summary.total', { count: all.length }), t('list.summary.running', { count: running }), problems > 0 && t('list.summary.problems', { count: problems }), isAdmin && hidden > 0 && t('list.summary.hidden', { count: hidden })].filter(Boolean).join(' · ')}</div>
      {updateMsg && <span role="status" className="c-sub">{updateMsg}</span>}
      {dlgStack}
      {q.data?.available && <ContainerAlerts list={every} />}
      <Card className="flex flex-col gap-3 !p-3 sm:!p-4">
        <div className="flex gap-2 flex-wrap items-center">
          <div role="radiogroup" aria-label={t('list.views.aria')} className="c-seg">
            {VIEWS.map((v) => (
              <button key={v.id} type="button" role="radio" aria-checked={view === v.id} aria-label={t(v.labelKey)} onClick={() => setView(v.id)}>
                <span aria-hidden className="ms text-[20px]">{v.icon}</span>
                <span className="hidden sm:inline">{t(v.labelKey)}</span>
              </button>
            ))}
          </div>
          <label className="c-search order-first sm:order-none w-full sm:w-auto">
            <span aria-hidden className="ms text-[18px] text-muted">search</span>
            <input aria-label={t('list.search')} placeholder={t('list.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <div className="xl:hidden inline-flex items-center gap-1 c-chip !px-2">
            <span aria-hidden className="ms !text-[16px]">swap_vert</span>
            <select
              aria-label={t('list.cols.container')}
              value={sortKey}
              onChange={(e) => handleSort(e.target.value as SortKey)}
              className="bg-transparent text-inherit text-xs font-semibold outline-none cursor-pointer pr-0.5"
            >
              <option value="name">{t('list.cols.container')}</option>
              <option value="cpu">CPU</option>
              <option value="ram">RAM</option>
              <option value="net">{t('list.cols.network')}</option>
              <option value="stack">{t('list.cols.stack')}</option>
              <option value="ports">{t('list.cols.ports')}</option>
              <option value="ip">IP</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir(sortDir === 'asc' ? 'desc' : 'asc')}
              className="bg-transparent border-0 p-0 text-inherit cursor-pointer inline-flex items-center"
              aria-label={sortDir === 'asc' ? 'Asc' : 'Desc'}
            >
              <span aria-hidden className="ms !text-[15px]">{sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward'}</span>
            </button>
          </div>
          <Filters
            problems={problems}
            stopped={stopped}
            updates={updates}
            hidden={hidden}
            isAdmin={isAdmin}
            values={{ grouped: grouped === 'si', onlyProblems, onlyStopped, onlyUpdates, showHidden }}
            set={{ grouped: (v) => setGrouped(v ? 'si' : 'no'), onlyProblems: setOnlyProblems, onlyStopped: setOnlyStopped, onlyUpdates: setOnlyUpdates, showHidden: setShowHidden }}
            onCheckUpdates={() => checkUpdates.mutate()}
            checking={checkUpdates.isPending}
            updateResult={updateMsg}
          />
        </div>
        {isAdmin && fresh.length > 0 && (
          <div className="s-next">
            <span aria-hidden className="ms">fiber_new</span>
            <span className="text-[13px] flex-1 min-w-0 break-words">{t('list.newContainers', { count: fresh.length, names: fresh.map((c) => c.name).join(', ') })}</span>
            <Button variant="ghost" onClick={addAllNew}>{t('list.addAll')}</Button>
          </div>
        )}
        {groups.map(([stack, items]) => {
          const stackCpu = items.reduce((sum, c) => sum + (liveStats(c)?.cpuPercent ?? 0), 0);
          const stackMem = items.reduce((sum, c) => sum + (liveStats(c)?.memBytes ?? 0), 0);
          return (
            <div key={stack ?? 'todos'} className="flex flex-col gap-2">
              {stack !== null && (
                <div className="flex items-center gap-3 flex-wrap">
                  <h2 className="font-semibold text-sm">
                    {stack === NO_STACK ? (
                      t('list.noStack')
                    ) : (
                      <Link
                        to={`/docker/proyectos/${encodeURIComponent(stack)}`}
                        className="text-ink hover:text-[var(--accent)] hover:underline transition-colors"
                      >
                        {stack}
                      </Link>
                    )}
                  </h2>
                  <span className="text-xs text-muted">{items.length}</span>
                  {(stackCpu > 0 || stackMem > 0) && (
                    <span className="text-xs text-muted tabular-nums">
                      CPU {stackCpu.toFixed(1)}% · RAM {fmtBytes(stackMem)}
                    </span>
                  )}
                  {stack !== NO_STACK && <button type="button" className="text-xs text-muted hover:text-ink" onClick={() => restartStack(stack)}>{t('list.restartStack')}</button>}
                  {stack !== NO_STACK && isAdmin && !items.some((c) => c.isSelf) && (
                    <button
                      type="button"
                      className="text-xs text-[var(--error)]/80 hover:text-[var(--error)] transition-colors cursor-pointer"
                      onClick={() => openDeleteStack(stack)}
                    >
                      {t('list.deleteStack')}
                    </button>
                  )}
                  {stackMsg[stack] && <span role="status" className="text-xs text-muted">{stackMsg[stack]}</span>}
                </div>
              )}
              <Group items={items} view={view} isAdmin={isAdmin} sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
            </div>
          );
        })}
        {visible.length === 0 && q.data && <p className="text-sm text-muted">{t('list.empty')}</p>}
      </Card>

      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => !deletePending && setDeleteTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('list.deleteStackModal.title', { stack: deleteTarget })}
            className="w-full max-w-md rounded-2xl bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-5 flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-title text-base font-bold text-[var(--ink)]">
                  {t('list.deleteStackModal.title', { stack: deleteTarget })}
                </h3>
                <p className="text-xs text-[var(--muted)] mt-1">
                  {t('list.deleteStackModal.note')}
                </p>
              </div>
              <button
                type="button"
                disabled={deletePending}
                onClick={() => setDeleteTarget(null)}
                className="w-8 h-8 rounded-lg grid place-items-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] cursor-pointer"
                aria-label={t('list.deleteStackModal.close')}
              >
                <span className="ms text-[18px]">close</span>
              </button>
            </div>

            <div className="flex flex-col gap-2.5 text-sm">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteVolumes}
                  onChange={(e) => setDeleteVolumes(e.target.checked)}
                  disabled={deletePending}
                  className="mt-0.5 accent-[var(--error)]"
                />
                <span>{t('list.deleteStackModal.volumes')}</span>
              </label>
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteDataFolder}
                  onChange={(e) => setDeleteDataFolder(e.target.checked)}
                  disabled={deletePending}
                  className="mt-0.5 accent-[var(--error)]"
                />
                <span>
                  <Trans
                    i18nKey="list.deleteStackModal.dataFolder"
                    ns="containers"
                    values={{ stack: deleteTarget }}
                    components={{ code: <code className="text-xs" /> }}
                  />
                </span>
              </label>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-[var(--muted)]">
                <Trans
                  i18nKey="list.deleteStackModal.typeConfirm"
                  ns="containers"
                  values={{ stack: deleteTarget }}
                  components={{ b: <strong className="text-[var(--ink)]" /> }}
                />
              </label>
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                disabled={deletePending}
                placeholder={deleteTarget}
                autoFocus
                className="w-full px-3 py-2 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-sm text-[var(--ink)] focus:outline-none focus:border-[var(--error)]"
              />
            </div>

            {deleteError && <p className="text-xs text-[var(--error)]">{deleteError}</p>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="ghost" disabled={deletePending} onClick={() => setDeleteTarget(null)}>
                {t('list.deleteStackModal.cancel')}
              </Button>
              <Button
                className="!bg-[var(--error)] !text-white hover:opacity-90"
                disabled={deleteConfirm !== deleteTarget || deletePending}
                onClick={() => void confirmDeleteStack()}
              >
                {deletePending ? t('list.deleteStackModal.deleting') : t('list.deleteStackModal.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
    </HostContext.Provider>
  );
}
