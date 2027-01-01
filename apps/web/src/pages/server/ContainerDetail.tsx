import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams, Link, useSearchParams, useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { useFormat } from '../../i18n/useFormat';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { Card, useConfirm } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';
import { useContainers } from './useServer';
import type { ContainerView } from './types';
import { useContainerHealth, linksOf, safeHttpUrl, AppIcon, CpuRing, DeleteDialog, HostContext, Net, Ports, RamRing, StateDot, UpdateSummary, liveStats, ContainerMenu, adminPath, ago, isRunning, lifeOf, useContainerAction, userPath } from './ContainerBits';
import { IconPicker } from './IconPicker';

import { ContainerFilesTab } from './ContainerFilesTab';

const Terminal = lazy(() => import('./Terminal'));

interface Sheet {
  name: string;
  image: string;
  restartPolicy: string | null;
  ports: { container: string; host: string }[];
  mounts: { source: string; target: string; type: string; readOnly: boolean }[];
  networks: string[];
  env: { key: string; value: string; masked: boolean }[];
}
interface Line {
  at: number | null;
  stream: 'stdout' | 'stderr';
  text: string;
}
interface UpdateStatus {
  image: string;
  status: 'up_to_date' | 'available' | 'unknown';
  checkedAt: number | null;
  localDigest: string | null;
  remoteDigest: string | null;
  localVersion: string | null;
  localCreated: number | null;
  remoteVersion: string | null;
  remoteCreated: number | null;
}

/** "12 sep 2026" from Unix seconds. */
function useFmtDay() {
  const { t } = useTranslation('containers');
  const f = useFormat();
  return (s: number | null | undefined): string => (s ? f.date(s * 1000) : t('detail.noDate'));
}

/** Short sha (first 12 hex) with the full one in the tooltip and a copy button. */
function Sha({ digest }: { digest: string | null }) {
  const { t } = useTranslation('containers');
  const [copied, setCopied] = useState(false);
  if (!digest) return <span className="c-sub">—</span>;
  return (
    <button type="button" title={t('detail.sha.copy', { digest })} onClick={() => { void navigator.clipboard?.writeText(digest).then(() => setCopied(true)).catch(() => undefined); }} className="flex items-center gap-1.5 font-mono text-[12px] text-[var(--ink-2)] bg-[var(--track)] rounded-lg px-2 py-1 max-w-full overflow-hidden">
      <span aria-hidden className="ms text-[15px]">content_copy</span>
      <span className="truncate">{`${digest.slice(0, 19)}…`}</span>
      {copied && <span className="text-[11px] text-muted">{t('detail.sha.copied')}</span>}
    </button>
  );
}

/** Updates card (admin only): Current vs Published, by sha, with version and date. */
function UpdatesCard({ c, status, checking, onCheck, onUpdate, onRollback, actions, statusLine }: {
  c: ContainerView; status?: UpdateStatus; checking: boolean; onCheck: () => void; onUpdate?: () => void; onRollback?: () => void;
  /** Own buttons (e.g. update Vigiarr); by default Check + Update. */
  actions?: ReactNode; statusLine?: ReactNode;
}) {
  const { t } = useTranslation('containers');
  const fmtDay = useFmtDay();
  const st = status?.status ?? c.update ?? 'unknown';
  const label = st === 'available' ? t('detail.updates.newVersion') : st === 'up_to_date' ? t('detail.updates.upToDate') : t('detail.updates.unchecked');
  const icon = st === 'available' ? 'upgrade' : st === 'up_to_date' ? 'check_circle' : 'help';
  return (
    <Card className="!p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <b className="text-[15px]">{t('detail.updates.title')}</b>
        <span className={`d-chip ${st === 'available' ? 'd-chip-run' : 'd-chip-ok'}`}><span aria-hidden className="ms text-[15px]">{icon}</span>{label}</span>
        {status?.checkedAt && status.checkedAt > 0 ? <span className="c-sub ml-auto">{t('detail.updates.checked', { ago: ago(status.checkedAt) })}</span> : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="item rounded-2xl p-3">
          <div className="mono-label">{t('update.current')}</div>
          <div className="text-xl font-bold">{status?.localVersion ?? '—'}</div>
          <div className="c-sub">{fmtDay(status?.localCreated)}</div>
          {c.createdAt && (
            <div className="c-sub mb-2">
              {t('update.installedAt', {
                date: new Date(c.createdAt).toLocaleString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
              })}
            </div>
          )}
          <Sha digest={status?.localDigest ?? null} />
        </div>
        <div className="item rounded-2xl p-3">
          <div className="mono-label">{t('update.published')}</div>
          <div className="text-xl font-bold">{status?.remoteVersion ?? '—'}</div>
          <div className="c-sub mb-2">{fmtDay(status?.remoteCreated)}</div>
          <Sha digest={status?.remoteDigest ?? null} />
        </div>
      </div>
      <div className="flex gap-2 flex-wrap">
        {actions ?? (<>
          <button type="button" className="c-tab c-tab-act disabled:opacity-50" onClick={onCheck} disabled={checking}><span aria-hidden className={`ms ${checking ? 'animate-spin' : ''}`}>{checking ? 'progress_activity' : 'sync'}</span>{checking ? t('detail.updates.checking') : t('detail.updates.checkNow')}</button>
          {st === 'available' && !c.isSelf && onUpdate && <button type="button" className="c-tab c-tab-act c-tab-pri" onClick={onUpdate}><span aria-hidden className="ms">upgrade</span>{status?.remoteVersion ? t('detail.updates.updateTo', { version: status.remoteVersion }) : t('detail.updates.update')}</button>}
          {!c.isSelf && onRollback && <button type="button" className="c-tab c-tab-act" onClick={onRollback}><span aria-hidden className="ms">history</span>{t('detail.updates.rollback')}</button>}
        </>)}
      </div>
      {statusLine}
      <div className="d-note"><span aria-hidden className="ms text-[18px]">info</span><div className="c-sub"><Trans i18nKey="detail.updates.note" ns="containers" components={{ b: <b /> }} /></div></div>
    </Card>
  );
}

const SELF_POLL_MS = 3000;
const SELF_TIMEOUT_MS = 10 * 60_000;
const SELF_ERRORS = ['busy', 'no_backup', 'not_found', 'docker_error'];

/**
 * Update Vigiarr from the panel: it is launched over SSH on the host (compose) and the panel
 * dies halfway through the change. /api/health is polled until a new start is seen
 * (different startedAt): that is the "all ok". If it does not come back, rolling back is offered.
 */
function SelfUpdateCard({ c, status, checking, onCheck }: { c: ContainerView; status?: UpdateStatus; checking: boolean; onCheck: () => void }) {
  const { t } = useTranslation('containers');
  const fmtDay = useFmtDay();
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'done' | 'timeout'>('idle');
  const [activeKind, setActiveKind] = useState<'update' | 'rollback' | 'restart'>('update');
  const [msg, setMsg] = useState<string>();
  const [newVersion, setNewVersion] = useState<string>();
  const bootBefore = useRef(0);

  useEffect(() => {
    if (phase !== 'waiting') return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const t0 = Date.now();
    const tick = async () => {
      if (stop) return;
      try {
        const h = await api<{ ok: boolean; version: string; startedAt: number }>('/health');
        if (h.startedAt > bootBefore.current) {
          setNewVersion(h.version);
          setPhase('done');
          qc.invalidateQueries({ queryKey: ['server', 'containers'] });
          qc.invalidateQueries({ queryKey: ['server', 'updateStatus'] });
          return;
        }
      } catch {
        /* down halfway through the change: keep waiting */
      }
      if (Date.now() - t0 > SELF_TIMEOUT_MS) {
        setPhase('timeout');
        return;
      }
      timer = setTimeout(() => void tick(), SELF_POLL_MS);
    };
    void tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [phase, qc]);

  async function launch(kind: 'update' | 'rollback' | 'restart') {
    setMsg(undefined);
    setNewVersion(undefined);
    setActiveKind(kind);
    try {
      bootBefore.current = (await api<{ startedAt: number }>('/health')).startedAt ?? 0;
    } catch {
      bootBefore.current = 0;
    }
    try {
      await api(`/admin/self-update/${kind}`, { method: 'POST' });
    } catch (e) {
      const code = (e as ApiError).code;
      setMsg(SELF_ERRORS.includes(code) ? t(`detail.selfUpdate.errors.${code}`) : t('errors.unknown', { code }));
      return;
    }
    setPhase('waiting');
  }

  const askUpdate = () => ask({
    title: t('detail.selfUpdate.title'),
    message: (<><UpdateSummary from={status?.localVersion} to={status?.remoteVersion} fromDate={fmtDay(status?.localCreated)} toDate={fmtDay(status?.remoteCreated)} /><p>{t('detail.selfUpdate.message')}</p></>),
    confirmLabel: t('detail.updates.update'), run: () => void launch('update'),
  });
  const askRollback = () => ask({
    title: t('detail.selfUpdate.rollbackTitle'),
    message: t('detail.selfUpdate.rollbackMessage'),
    confirmLabel: t('detail.updates.rollback'), run: () => void launch('rollback'),
  });
  const askRestart = () => ask({
    title: t('detail.selfUpdate.restartTitle'),
    message: t('detail.selfUpdate.restartMessage'),
    confirmLabel: t('detail.selfUpdate.restart'), run: () => void launch('restart'),
  });

  const actions = phase === 'waiting' ? (
    <span className="c-tab c-tab-act" role="status"><span aria-hidden className="ms animate-spin">progress_activity</span>{activeKind === 'restart' ? t('detail.selfUpdate.restarting') : t('detail.selfUpdate.updating')}</span>
  ) : (
    <>
      <button type="button" className="c-tab c-tab-act disabled:opacity-50" onClick={onCheck} disabled={checking}><span aria-hidden className={`ms ${checking ? 'animate-spin' : ''}`}>{checking ? 'progress_activity' : 'sync'}</span>{checking ? t('detail.updates.checking') : t('detail.updates.checkNow')}</button>
      {c.update === 'available' && <button type="button" className="c-tab c-tab-act c-tab-pri" onClick={askUpdate}><span aria-hidden className="ms">upgrade</span>{status?.remoteVersion ? t('detail.selfUpdate.updateTo', { version: status.remoteVersion }) : t('detail.selfUpdate.update')}</button>}
      <button type="button" className="c-tab c-tab-act" onClick={askRestart}><span aria-hidden className="ms">restart_alt</span>{t('detail.selfUpdate.restart')}</button>
      <button type="button" className="c-tab c-tab-act" onClick={askRollback}><span aria-hidden className="ms">history</span>{t('detail.updates.rollback')}</button>
    </>
  );
  const statusLine = phase === 'done' ? (
    <p role="status" className="text-sm font-semibold" style={{ color: 'var(--ok)' }}>
      {activeKind === 'restart' ? t('detail.selfUpdate.restarted') : newVersion ? t('detail.selfUpdate.doneTo', { version: newVersion }) : t('detail.selfUpdate.done')}
    </p>
  ) : phase === 'timeout' ? (
    <p role="alert" className="text-sm text-error">{t('detail.selfUpdate.timeout')}</p>
  ) : msg ? (
    <p role="alert" className="text-sm text-error">{msg}</p>
  ) : undefined;

  return (<>
    <UpdatesCard c={c} status={status} checking={checking} onCheck={onCheck} actions={actions} statusLine={statusLine} />
    {dlg}
  </>);
}
const ERR = /error|fatal|panic|exception/i;
const MAX_LINES = 2000;

/** Docker restart policy in plain language ("unless-stopped" as is says nothing). */
export function restartPolicyLabel(p: string | null | undefined): string {
  if (!p || p === 'no') return p === 'no' ? i18n.t('containers:detail.policy.no') : '—';
  if (p === 'always') return i18n.t('containers:detail.policy.always');
  if (p === 'unless-stopped') return i18n.t('containers:detail.policy.unlessStopped');
  if (p === 'on-failure') return i18n.t('containers:detail.policy.onFailure');
  const m = /^on-failure:(\d+)$/.exec(p);
  if (m) return i18n.t('containers:detail.policy.onFailureMax', { count: Number(m[1]) });
  return p;
}

/** Live logs over WebSocket, with reconnection (1 s → 30 s) and visible status. */
function useLiveLogs(name: string, initial: Line[] | undefined) {
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  // The initial tail does not overwrite lines that already arrived live.
  useEffect(() => {
    if (initial) setLines((live) => [...initial, ...live].slice(-MAX_LINES));
  }, [initial]);
  useEffect(() => {
    setLines([]);
    setState('connecting');
    if (typeof WebSocket === 'undefined' || typeof location === 'undefined') return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws: WebSocket | undefined;
    let retry = 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const pending: Line[] = [];
    let stopped = false;
    const flush = () => {
      flushTimer = undefined;
      if (!pending.length) return;
      const batch = pending.splice(0);
      setLines((l) => [...l, ...batch].slice(-MAX_LINES));
    };
    const connect = () => {
      try {
        ws = new WebSocket(`${proto}//${location.host}/api/ws/logs/${encodeURIComponent(name)}`);
      } catch {
        return;
      }
      ws.onopen = () => {
        retry = 1000;
        setState('live');
      };
      ws.onmessage = (e) => {
        try {
          const m = JSON.parse(String(e.data));
          if (m.type === 'line') {
            pending.push(m.line);
            if (!flushTimer) flushTimer = setTimeout(flush, 100);
          }
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (stopped) return;
        setState('reconnecting');
        timer = setTimeout(connect, retry);
        retry = Math.min(retry * 2, 30_000);
      };
    };
    connect();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (flushTimer) clearTimeout(flushTimer);
      ws?.close();
    };
  }, [name]);
  return { lines, state };
}

type Tab = 'resumen' | 'logs' | 'archivos' | 'terminal' | 'configuracion' | 'editar';
const TABS: { id: Tab; labelKey: string; icon: string; admin?: boolean }[] = [
  { id: 'resumen', labelKey: 'detail.tabs.summary', icon: 'monitoring' },
  { id: 'logs', labelKey: 'detail.tabs.logs', icon: 'article' },
  { id: 'archivos', labelKey: 'detail.tabs.files', icon: 'folder_open', admin: true },
  { id: 'terminal', labelKey: 'detail.tabs.terminal', icon: 'terminal', admin: true },
  { id: 'configuracion', labelKey: 'detail.tabs.config', icon: 'tune' },
  { id: 'editar', labelKey: 'detail.tabs.edit', icon: 'edit', admin: true },
];

interface AiDiagnosis {
  cause: string;
  fix: string;
  provider?: string;
  model?: string;
}

function AiDiagnoseBox({ name, logLines }: { name: string; logLines?: string[] }) {
  const { t } = useTranslation('containers');
  const diagnose = useMutation({
    mutationFn: () =>
      api<AiDiagnosis>('/admin/docker/diagnose', {
        method: 'POST',
        json: {
          kind: 'container',
          target: name,
          ...(logLines?.length ? { logTail: logLines.slice(-60).join('\n') } : {}),
        },
      }),
  });
  const errCode = (diagnose.error as ApiError | null)?.code;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          className="c-btn"
          disabled={diagnose.isPending}
          onClick={() => diagnose.mutate()}
        >
          <span className={`ms text-[16px] ${diagnose.isPending ? 'animate-spin' : ''}`} aria-hidden>
            {diagnose.isPending ? 'progress_activity' : 'auto_awesome'}
          </span>
          {diagnose.isPending ? t('detail.logs.diagnosing') : t('detail.logs.diagnose')}
        </button>
      </div>
      {diagnose.error && (
        <p role="alert" className="text-xs text-error m-0">
          {errCode === 'ai_not_configured' ? t('detail.logs.diagnosisNoAi') : (diagnose.error as ApiError).detail || t('detail.logs.diagnosisError')}
        </p>
      )}
      {diagnose.data && (
        <div className="rounded-xl border border-border bg-surface-2 p-3 flex flex-col gap-2 text-xs">
          <div className="flex items-center gap-1.5 font-bold text-ink">
            <span className="ms text-[16px] text-[var(--accent)]" aria-hidden>auto_awesome</span>
            <span>{t('detail.logs.diagnosisTitle')}</span>
            {diagnose.data.model && <span className="c-sub font-mono ml-auto">{diagnose.data.model}</span>}
          </div>
          <div>
            <b className="text-muted block mb-0.5">{t('detail.logs.diagnosisCause')}</b>
            <p className="m-0 text-ink whitespace-pre-wrap">{diagnose.data.cause}</p>
          </div>
          {diagnose.data.fix && (
            <div>
              <b className="text-muted block mb-0.5">{t('detail.logs.diagnosisFix')}</b>
              <p className="m-0 text-ink whitespace-pre-wrap">{diagnose.data.fix}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Logs({ name, isAdmin = false }: { name: string; isAdmin?: boolean }) {
  const { t } = useTranslation('containers');
  const logs = useQuery({ queryKey: ['server', 'logs', name], queryFn: () => api<{ lines: Line[] }>(`/server/containers/${encodeURIComponent(name)}/logs?tail=300`) });
  const { lines, state } = useLiveLogs(name, logs.data?.lines);
  const [q, setQ] = useState('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [showTime, setShowTime] = useState(false);
  const [follow, setFollow] = useState(true);
  const preRef = useRef<HTMLPreElement>(null);
  const shown = useMemo(
    () => lines.filter((l) => (!onlyErrors || l.stream === 'stderr' || ERR.test(l.text)) && (!q || l.text.toLowerCase().includes(q.toLowerCase()))),
    [lines, q, onlyErrors],
  );

  useEffect(() => {
    if (follow && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [shown.length, follow]);

  function downloadLogs() {
    const body = shown
      .map((l) => (l.at ? `${new Date(l.at).toISOString()} [${l.stream}] ${l.text}` : l.text))
      .join('\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.log`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex gap-3 items-center flex-wrap">
        <div className="mono-label flex-1">{t('detail.logs.title', { state: t(`detail.logs.state.${state}`) })}</div>
        <input aria-label={t('detail.logs.searchAria')} placeholder={t('detail.logs.searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} className="h-9 rounded-lg bg-surface-2 border border-border px-3 text-sm" />
        <label className="flex items-center gap-1.5 text-sm cursor-pointer">
          <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} aria-label={t('detail.logs.onlyErrors')} />
          {t('detail.logs.onlyErrors')}
        </label>
        <label className="flex items-center gap-1.5 text-sm cursor-pointer">
          <input type="checkbox" checked={showTime} onChange={(e) => setShowTime(e.target.checked)} aria-label={t('detail.logs.timestamps')} />
          {t('detail.logs.timestamps')}
        </label>
        <label className="flex items-center gap-1.5 text-sm cursor-pointer">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} aria-label={t('detail.logs.follow')} />
          {t('detail.logs.follow')}
        </label>
        <button type="button" className="c-btn" onClick={downloadLogs} disabled={shown.length === 0}>
          <span className="ms text-[16px]" aria-hidden>download</span>
          {t('detail.logs.download')}
        </button>
      </div>
      {isAdmin && <AiDiagnoseBox name={name} logLines={lines.map((l) => l.text)} />}
      <pre ref={preRef} className="font-mono text-xs bg-surface-2 rounded-xl p-3 h-[60vh] overflow-auto whitespace-pre-wrap">
        {shown.map((l, i) => (
          <div key={i} style={{ color: l.stream === 'stderr' ? 'var(--error)' : undefined }}>
            {showTime && l.at ? (
              <span className="text-muted mr-2 select-none">{new Date(l.at).toLocaleTimeString()}</span>
            ) : null}
            {l.text}
          </div>
        ))}
      </pre>
    </Card>
  );
}

/** Raw container inspection (`docker inspect`): admin only, because it includes variables with secrets. */
function RawInspect({ name }: { name: string }) {
  const { t } = useTranslation('containers');
  const q = useQuery({ queryKey: ['admin', 'inspect', name], queryFn: () => api<unknown>(`/admin/docker/containers/${encodeURIComponent(name)}/inspect`) });
  const [copied, setCopied] = useState(false);
  const text = q.data !== undefined ? JSON.stringify(q.data, null, 2) : '';
  return (
    <Card className="text-sm flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="mono-label flex-1">{t('detail.inspect.title')}</div>
        <button type="button" className="c-btn" disabled={!text} onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? t('detail.inspect.copied') : t('detail.inspect.copy')}</button>
      </div>
      {q.isLoading ? (
        <p className="text-muted">{t('detail.loading')}</p>
      ) : q.error ? (
        <p className="text-error">{t('detail.inspect.error')}</p>
      ) : (
        <pre className="font-mono text-xs bg-surface-2 rounded-xl p-3 max-h-[60vh] overflow-auto whitespace-pre">{text}</pre>
      )}
    </Card>
  );
}

function Config({ s, name, isAdmin }: { s: Sheet | undefined; name: string; isAdmin: boolean }) {
  const { t } = useTranslation('containers');
  if (!s) return null;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
      <Card className="flex flex-col gap-2 text-sm">
        <div className="mono-label">{t('detail.config.sheet')}</div>
        <div>{t('detail.config.image')} <b>{s.image}</b></div>
        <div>{t('detail.config.restart')} {restartPolicyLabel(s.restartPolicy)}</div>
        <div>{t('detail.config.ports')} {s.ports.map((p) => `${p.host} → ${p.container}`).join(', ') || '—'}</div>
        <div>{t('detail.config.networks')} {s.networks.join(', ') || '—'}</div>
        <div>
          {t('detail.config.volumes')}
          <ul className="ml-4 list-disc">{s.mounts.map((m) => <li key={m.target}>{m.source} → {m.target}{m.readOnly ? ` ${t('detail.config.readOnly')}` : ''}</li>)}</ul>
        </div>
      </Card>
      <Card className="text-sm">
        <div className="mono-label mb-2">{t('detail.config.variables')}</div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs">
          {s.env.map((e) => (
            <div key={e.key} className="contents">
              <dt className="text-muted">{e.key}</dt>
              <dd className="break-all">{e.value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      </div>
      {isAdmin && <RawInspect name={name} />}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <b className="text-sm">{label}</b>
      <div className="text-sm">{children}</div>
    </div>
  );
}

const ALERT_ICON: Record<string, string> = { restarts: 'restart_alt', ram: 'trending_up', cpu: 'speed', log_size: 'description', log_errors: 'error' };

/** CPU and RAM history of the container (samples every 5 min). */
function ContainerHistory({ name }: { name: string }) {
  const { t } = useTranslation('containers');
  const [range, setRange] = useState<'24h' | '7d'>('24h');
  const q = useQuery({ queryKey: ['server', 'containers', name, 'history', range], queryFn: () => api<{ at: number; cpu: number; mem: number }[]>(`/server/containers/${encodeURIComponent(name)}/history?range=${range}`) });
  const pts = Array.isArray(q.data) ? q.data : [];
  const w = 1000;
  const h = 140;
  const maxMem = Math.max(1, ...pts.map((p) => p.mem));
  const maxCpu = Math.max(10, ...pts.map((p) => p.cpu));
  const path = (vals: number[], top: number) => vals.map((v, i) => `${i ? 'L' : 'M'}${((i / Math.max(1, vals.length - 1)) * w).toFixed(1)} ${(h - (v / top) * (h - 6) - 3).toFixed(1)}`).join(' ');
  return (
    <section aria-label={t('detail.history.aria')} className="bg-surface border border-border rounded-card p-4">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <b className="text-[15px]">{t('detail.history.title')}</b>
        <span className="flex items-center gap-1 c-sub"><i className="w-2.5 h-[3px] rounded inline-block" style={{ background: 'var(--accent)' }} />{t('detail.history.cpuMax', { value: Math.round(maxCpu) })}</span>
        <span className="flex items-center gap-1 c-sub"><i className="w-2.5 h-[3px] rounded inline-block" style={{ background: '#7c5cff' }} />{t('detail.history.ramMax', { value: fmtBytes(maxMem, 0) })}</span>
        <div className="c-seg ml-auto">
          {(['24h', '7d'] as const).map((r) => <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}>{r === '24h' ? t('detail.history.h24') : t('detail.history.d7')}</button>)}
        </div>
      </div>
      <div className="chart-box rounded-2xl p-2.5">
        {pts.length < 2 ? (
          <p className="c-sub py-10 text-center">{t('detail.history.empty')}</p>
        ) : (
          <svg role="img" aria-label={t('detail.history.chartAria')} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full block" style={{ height: 150 }}>
            {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={w} y1={h * f} y2={h * f} stroke="var(--track)" vectorEffect="non-scaling-stroke" />)}
            <path d={path(pts.map((p) => p.mem), maxMem)} fill="none" stroke="#7c5cff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <path d={path(pts.map((p) => p.cpu), maxCpu)} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </div>
    </section>
  );
}

function Overview({ c, isAdmin, status, checking, onCheck, onUpdate }: { c: ContainerView; isAdmin: boolean; status?: UpdateStatus; checking: boolean; onCheck: () => void; onUpdate: () => void }) {
  const { t } = useTranslation('containers');
  const fmt = useFormat();
  const st = liveStats(c);
  const rawHealth = useContainerHealth()?.[c.name];
  const health = rawHealth && Array.isArray(rawHealth.alerts) ? rawHealth : undefined;
  const act = useContainerAction();
  const { ask, dlg } = useConfirm();
  const askRollback = () => ask({
    title: t('detail.rollbackTitle', { name: c.name }),
    message: t('detail.rollbackMessage'),
    confirmLabel: t('detail.updates.rollback'),
    run: () => act.run({ url: `${adminPath(c)}/rollback` }),
  });
  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-4 flex flex-wrap gap-x-8 gap-y-4 items-center">
        <div className="flex items-center gap-2.5">{st ? <CpuRing c={c} size={64} stroke={7} /> : <span className="text-muted">—</span>}<b>{t('ring.cpu')}</b></div>
        <div className="flex items-center gap-2.5">
          {st ? <RamRing c={c} size={64} stroke={7} /> : <span className="text-muted">—</span>}
          <div><b>{t('ring.ram')}</b>{st && <div className="c-sub">{t('detail.overview.ramOf', { used: fmtBytes(st.memBytes), total: fmtBytes(st.memLimit) })}</div>}</div>
        </div>
        <Stat label={t('detail.overview.network')}><Net c={c} /></Stat>
        <Stat label={t('detail.overview.ports')}><Ports c={c} /></Stat>
        <Stat label="IP"><span className="c-sub font-mono">{c.ip ?? '—'}</span></Stat>
        <Stat label={t('detail.overview.restarts')}>
          <span className="c-sub">{health ? t('detail.overview.restartsSummary', { h24: health.restarts24h, d7: health.restarts7d }) : c.restartCount}</span>
          {health?.lastCrashAt ? (
            <span className="c-sub block text-[11px]">
              {t('detail.overview.lastCrash', { when: fmt.dateTime(health.lastCrashAt), ago: ago(health.lastCrashAt) })}
            </span>
          ) : null}
        </Stat>
        <Stat label={t('detail.overview.state')}><span className="c-sub"><StateDot c={c} />{lifeOf(c) ? ` · ${lifeOf(c)}` : ''}</span></Stat>
      </Card>
      {isAdmin && (c.state === 'exited' || c.state === 'dead' || c.state === 'restarting' || c.health === 'unhealthy') && (
        <Card className="!p-4">
          <AiDiagnoseBox name={c.name} />
        </Card>
      )}
      {health && health.alerts.length > 0 && (
        <section aria-label={t('detail.overview.alertsAria')} className="bg-surface border border-border rounded-card p-4">
          <b className="text-[15px]">{t('detail.overview.alerts')}</b>
          {health.alerts.map((a) => (
            <div key={a.kind} className="s-act">
              <span aria-hidden className="ms" style={a.severity === 'bad' ? { color: 'var(--bad-ink)', background: 'var(--bad-bg)' } : { color: 'var(--c-warn-ink)', background: 'var(--c-warn-bg)' }}>{ALERT_ICON[a.kind] ?? 'warning'}</span>
              <div className="min-w-0"><b className="text-[13px]">{a.title}</b><div className="c-sub !text-[11px]">{a.detail}</div></div>
            </div>
          ))}
        </section>
      )}
      <ContainerHistory name={c.name} />
      <Card className="!p-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={t('detail.overview.links')}>
          {linksOf(c).map((l) => safeHttpUrl(l)).filter((l): l is string => Boolean(l)).length ? (
            <ul className="flex flex-col gap-1">{linksOf(c).map((l) => safeHttpUrl(l)).filter((l): l is string => Boolean(l)).map((l) => <li key={l}><a className="underline break-all" href={l} target="_blank" rel="noreferrer">{l}</a></li>)}</ul>
          ) : (
            <span className="c-sub">{t('detail.overview.noLink')}</span>
          )}
        </Stat>
        <Stat label={t('detail.overview.image')}><span className="c-sub break-all">{c.image}</span></Stat>
        <Stat label="Stack"><span className="c-sub">{c.stack ?? t('list.noStack')}</span></Stat>
        <Stat label={t('detail.overview.restartPolicy')}><span className="c-sub">{restartPolicyLabel(c.restartPolicy)}</span></Stat>
      </Card>
      {isAdmin && (c.isSelf
        ? <SelfUpdateCard c={c} status={status} checking={checking} onCheck={onCheck} />
        : <UpdatesCard c={c} status={status} checking={checking} onCheck={onCheck} onUpdate={onUpdate} onRollback={askRollback} statusLine={act.msg ? <span role="alert" className="text-sm text-error">{act.msg}</span> : undefined} />)}
      {dlg}
    </div>
  );
}

/** Links (several; the first is the main one), icon and admin options. */
function Edit({ c }: { c: ContainerView }) {
  const { t } = useTranslation('containers');
  const act = useContainerAction();
  const { ask, dlg } = useConfirm();
  const [links, setLinks] = useState<string[]>(linksOf(c).length ? linksOf(c) : ['']);
  const [icon, setIcon] = useState(c.icon);
  const [picker, setPicker] = useState(false);
  const [saved, setSaved] = useState(false);
  const set = (i: number, v: string) => setLinks((l) => l.map((x, j) => (j === i ? v : x)));
  const move = (i: number, d: -1 | 1) => setLinks((l) => { const n = [...l]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const meta = (json: unknown) => act.run({ url: `${adminPath(c)}/meta`, method: 'PATCH', json });
  useEffect(() => setIcon(c.icon), [c.icon]);
  function save() {
    const clean = links.map((l) => l.trim()).filter(Boolean);
    meta({ links: clean.length ? clean : null });
    // The icon is downloaded and saved in the panel; empty = go back to the image's.
    const url = icon.trim();
    if (!url) act.run({ url: `${adminPath(c)}/icon`, method: 'POST', json: { auto: true } });
    else if (url !== c.icon) act.run({ url: `${adminPath(c)}/icon`, method: 'POST', json: { url } });
    setSaved(true);
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <h3 className="font-semibold">{t('detail.overview.links')}</h3>
        <p className="text-sm text-muted">{t('detail.edit.linksNote')}</p>
        {links.map((l, i) => (
          <div key={i} className="flex gap-1.5 items-center">
            <input aria-label={t('detail.edit.link', { n: i + 1 })} size={1} value={l} placeholder="http://192.168.1.2:8080" onChange={(e) => set(i, e.target.value)} className="h-10 flex-1 min-w-0 rounded-xl bg-surface-2 border border-border px-3 text-sm font-mono" />
            <button type="button" aria-label={t('detail.edit.up')} disabled={i === 0} onClick={() => move(i, -1)} className="w-8 h-8 rounded-lg grid place-items-center text-muted disabled:opacity-30"><span className="ms">arrow_upward</span></button>
            <button type="button" aria-label={t('detail.edit.remove')} onClick={() => setLinks((x) => x.filter((_, j) => j !== i))} className="w-8 h-8 rounded-lg grid place-items-center text-muted"><span className="ms">close</span></button>
          </div>
        ))}
        {links.length < 6 && <button type="button" className="text-sm text-left" style={{ color: 'var(--selected-bg)' }} onClick={() => setLinks((l) => [...l, ''])}>{t('detail.edit.addLink')}</button>}
        <h3 className="font-semibold mt-2">{t('detail.edit.icon')}</h3>
        <div className="flex gap-2 items-center">
          <img src={icon} alt="" className="w-11 h-11 rounded-xl bg-white p-1.5 object-contain border border-border shrink-0" />
          <input aria-label={t('detail.edit.iconUrl')} size={1} value={icon} onChange={(e) => setIcon(e.target.value)} className="h-10 flex-1 min-w-0 rounded-xl bg-surface-2 border border-border px-3 text-sm font-mono" />
          <button type="button" className="c-tab c-tab-act shrink-0" onClick={() => setPicker(true)}><span aria-hidden className="ms">image_search</span>{t('detail.edit.search')}</button>
        </div>
        <p className="text-xs text-muted">{t('detail.edit.iconNote')}</p>
        <div className="flex gap-2 items-center flex-wrap">
          <button type="button" className="c-tab c-tab-act c-tab-pri" onClick={save}><span aria-hidden className="ms">save</span>{t('detail.edit.save')}</button>
          {act.pending && <span className="text-sm text-muted">{t('detail.edit.saving')}</span>}
          {saved && !act.pending && !act.msg && <span role="status" className="text-sm text-muted">{t('detail.edit.saved')}</span>}
          {act.msg && <span role="alert" className="text-sm text-error">{act.msg}</span>}
        </div>
        {picker && <IconPicker c={c} onClose={() => setPicker(false)} onPicked={(ic) => ic && setIcon(ic)} />}
      </Card>
      <Card className="flex flex-col gap-2 items-start">
        <h3 className="font-semibold">{t('detail.edit.more')}</h3>
        <button type="button" className="c-tab c-tab-act" onClick={() => meta({ important: !c.important })}><span aria-hidden className="ms">{c.important ? 'star' : 'star_border'}</span>{c.important ? t('detail.edit.unmarkImportant') : t('detail.edit.markImportant')}</button>
        {!c.isSelf && <button type="button" className="c-tab c-tab-act" onClick={() => meta({ status: c.status === 'hidden' ? 'visible' : 'hidden' })}><span aria-hidden className="ms">{c.status === 'hidden' ? 'visibility' : 'visibility_off'}</span>{c.status === 'hidden' ? t('detail.edit.showInList') : t('detail.edit.hideFromList')}</button>}
        {!c.isSelf && <button type="button" className="c-tab c-tab-act" onClick={() => ask({ title: t('detail.rollbackTitle', { name: c.name }), confirmLabel: t('detail.updates.rollback'), run: () => act.run({ url: `${adminPath(c)}/rollback` }) })}><span aria-hidden className="ms">history</span>{t('detail.updates.rollback')}</button>}
      </Card>
      {dlg}
    </div>
  );
}

function TerminalTab({ name }: { name: string }) {
  const { t } = useTranslation('containers');
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Card className="flex flex-col gap-2 items-start">
        <p className="text-sm"><Trans i18nKey="detail.terminalTab.intro" ns="containers" values={{ name }} components={{ b: <b /> }} /></p>
        <p className="text-xs text-muted">{t('detail.terminalTab.note')}</p>
        <button type="button" className="c-tab c-tab-act c-tab-pri" onClick={() => setOpen(true)}><span aria-hidden className="ms">terminal</span>{t('detail.terminalTab.open')}</button>
      </Card>
    );
  return (
    <Card>
      <Suspense fallback={<p className="text-sm text-muted">{t('detail.loading')}</p>}>
        <Terminal name={name} />
      </Suspense>
    </Card>
  );
}

export function ContainerDetail({ isAdmin = false }: { isAdmin?: boolean }) {
  const { t } = useTranslation('containers');
  const fmtDay = useFmtDay();
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tabs = TABS.filter((tb) => !tb.admin || isAdmin);
  const tab = (tabs.find((tb) => tb.id === params.get('tab'))?.id ?? 'resumen') as Tab;
  const list = useContainers(isAdmin);
  const c = list.data?.available ? list.data.containers.find((x) => x.name === name) : undefined;
  const sheet = useQuery({ queryKey: ['server', 'sheet', name], queryFn: () => api<Sheet>(`/server/containers/${encodeURIComponent(name)}/sheet`) });
  const act = useContainerAction();
  const qc = useQueryClient();
  const updateStatus = useQuery({ queryKey: ['server', 'updateStatus', name], queryFn: () => api<UpdateStatus>(`/admin/docker/containers/${encodeURIComponent(name)}/update-status`), enabled: isAdmin });
  const checkNow = useMutation({
    mutationFn: () => api<UpdateStatus>(`/admin/docker/containers/${encodeURIComponent(name)}/update-check`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['server', 'updateStatus', name] });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    },
  });
  const navigate = useNavigate();
  const [del, setDel] = useState(false);
  const [more, setMore] = useState(false);
  const { ask, dlg } = useConfirm();

  const composeProject = c?.stack || (sheet.data as any)?.labels?.['com.docker.compose.project'] || null;
  const isCompose = Boolean(composeProject);

  const [isEditing, setIsEditing] = useState(false);
  const [editVal, setEditVal] = useState(name);
  const [renameError, setRenameError] = useState<string | null>(null);

  useEffect(() => {
    setEditVal(name);
    setIsEditing(false);
    setRenameError(null);
  }, [name]);

  const renameMut = useMutation({
    mutationFn: async (newName: string) => {
      return await api<{ ok: true; name: string }>(
        `/admin/docker/containers/${encodeURIComponent(name)}/rename`,
        { method: 'POST', json: { name: newName } }
      );
    },
    onSuccess: (data) => {
      setIsEditing(false);
      setRenameError(null);
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
      qc.invalidateQueries({ queryKey: ['containers'] });
      navigate(`/docker/contenedores/${encodeURIComponent(data.name)}`, { replace: true });
    },
    onError: (e: any) => {
      const code = e?.code || e?.message || 'error';
      if (code === 'already_exists') setRenameError(t('detail.rename.exists'));
      else if (code === 'invalid_name' || code === 'invalid_body') setRenameError(t('detail.rename.invalid'));
      else if (code === 'managed_by_compose') setRenameError(t('detail.rename.compose'));
      else setRenameError(t('detail.rename.error'));
    },
  });

  const isLoaded = Boolean(c || sheet.data);

  const handleSave = () => {
    const trimmed = editVal.trim();
    if (!trimmed) {
      setRenameError(t('detail.rename.empty'));
      return;
    }
    if (trimmed === name) {
      setIsEditing(false);
      return;
    }
    setRenameError(null);
    renameMut.mutate(trimmed);
  };

  const handleCancel = () => {
    setIsEditing(false);
    setEditVal(name);
    setRenameError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  const err = sheet.error as ApiError | null;
  if (err) {
    return (
      <div className="flex flex-col gap-4">
        <Link to="/docker/contenedores" className="text-sm text-muted">{t('detail.back')}</Link>
        <Card>
          <div className="font-semibold">{err.status === 404 ? t('detail.notFound.title') : t('detail.dockerDown.title')}</div>
          <p className="text-sm text-muted">{err.status === 404 ? t('detail.notFound.note') : t('detail.dockerDown.note')}</p>
        </Card>
      </div>
    );
  }
  const running = c ? isRunning(c) : false;
  const paused = c?.state === 'paused';
  const u = updateStatus.data;
  const updateSummary = u ? <UpdateSummary from={u.localVersion} to={u.remoteVersion} fromDate={fmtDay(u.localCreated)} toDate={fmtDay(u.remoteCreated)} /> : undefined;
  const update = () => c && ask({ title: t('list.updateTitle', { name: c.name }), message: updateSummary, confirmLabel: t('list.updateConfirm'), run: () => act.runAction('update', { url: `${adminPath(c)}/update` }) });
  const kill = () => c && ask({ title: t('menu.forceTitle', { name: c.name }), message: t('menu.forceMessage'), confirmLabel: t('menu.forceStop'), danger: true, run: () => act.runAction('kill', { url: `${adminPath(c)}/kill` }) });
  const hasUpdate = !!c && isAdmin && c.update === 'available' && !c.isSelf;
  /** On mobile: 5 equal buttons with the name below; the rest, under "More". */
  const btn = (action = '', extra = '') => {
    const isSuccess = act.successAction === action;
    const isPending = act.pending && act.lastAction === action;
    return `c-btn c-qa transition-all duration-200 ${
      isSuccess ? '!text-ok bg-ok/10' : ''
    } ${isPending ? 'opacity-80' : ''} ${extra}`;
  };
  const icon = (n: string, action = '') => {
    const isPending = act.pending && act.lastAction === action;
    const isSuccess = act.successAction === action;
    return (
      <span
        aria-hidden
        className={`ms ${isPending ? 'animate-spin' : isSuccess ? 'animate-pulse text-ok' : ''}`}
      >
        {isPending ? 'progress_activity' : n}
      </span>
    );
  };
  return (
    <HostContext.Provider value={list.data?.available ? (list.data.host ?? null) : null}>
    <div className="flex flex-col gap-4">
      <Link to="/docker/contenedores" className="text-sm text-muted">{t('detail.back')}</Link>
      <Card className="flex flex-col gap-4 !p-4">
        <div className="flex flex-col 2xl:flex-row 2xl:items-center gap-4">
        <div className="flex items-center gap-4 min-w-0">
          {c && <AppIcon c={c} isAdmin={isAdmin} size="lg" onUpdate={c.isSelf ? undefined : update} />}
          <div className="min-w-0">
            {isEditing ? (
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    aria-label={t('detail.rename.newName')}
                    autoFocus
                    value={editVal}
                    onChange={(e) => setEditVal(e.target.value)}
                    onKeyDown={handleKeyDown}
                    disabled={renameMut.isPending}
                    className="h-9 px-3 rounded-xl bg-surface-2 border border-border text-lg font-bold font-mono focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                  <button
                    type="button"
                    aria-label={t('detail.rename.confirm')}
                    title={t('detail.rename.saveHint')}
                    onClick={handleSave}
                    disabled={renameMut.isPending}
                    className="w-8 h-8 rounded-lg grid place-items-center bg-accent text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <span aria-hidden className="ms text-[18px]">
                      {renameMut.isPending ? 'progress_activity' : 'check'}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('detail.rename.cancel')}
                    title={t('detail.rename.cancelHint')}
                    onClick={handleCancel}
                    disabled={renameMut.isPending}
                    className="w-8 h-8 rounded-lg grid place-items-center text-muted hover:bg-surface-2 disabled:opacity-50"
                  >
                    <span aria-hidden className="ms text-[18px]">close</span>
                  </button>
                </div>
                {renameError && (
                  <span role="alert" className="text-xs text-error">
                    {renameError}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  className={`text-2xl font-bold ${!isCompose && isAdmin && isLoaded ? 'cursor-pointer select-none' : ''}`}
                  onDoubleClick={() => {
                    if (!isCompose && isAdmin && isLoaded) {
                      setIsEditing(true);
                    }
                  }}
                  title={!isCompose && isAdmin && isLoaded ? t('detail.rename.hint') : undefined}
                >
                  {name}
                </h2>
                {isCompose ? (
                  <span
                    title={t('detail.compose.managed', { project: composeProject })}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-[var(--track)] text-muted"
                  >
                    <span aria-hidden className="ms text-[14px]">lock</span>
                    <span className="hidden sm:inline">{t('detail.compose.label')}</span>
                    {composeProject ? (
                      <Link
                        to={`/docker/proyectos/${encodeURIComponent(composeProject)}`}
                        className="hover:underline font-mono"
                      >
                        {composeProject}
                      </Link>
                    ) : null}
                  </span>
                ) : (
                  isAdmin && isLoaded && (
                    <button
                      type="button"
                      aria-label={t('detail.rename.button')}
                      title={t('detail.rename.button')}
                      onClick={() => setIsEditing(true)}
                      className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-[var(--ink)] hover:bg-surface-2 transition-colors"
                    >
                      <span aria-hidden className="ms text-[16px]">edit</span>
                    </button>
                  )
                )}
              </div>
            )}
            {c && (
              <div className="c-sub mt-0.5">
                <StateDot c={c} />
                {c.startedAt && running ? ` · ${ago(c.startedAt)}` : ''}
                {c.createdAt ? ` · ${t('update.installedAt', { date: new Date(c.createdAt).toLocaleString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) })}` : ''}
                <span className="hidden md:inline"> · {c.stack ?? t('list.noStack')} · <span className="break-all">{c.image}</span></span>
              </div>
            )}
          </div>
        </div>
        {c && (
          <div className="grid grid-cols-4 md:flex md:flex-wrap gap-1.5 2xl:ml-auto 2xl:justify-end">
            {hasUpdate && <button type="button" className={btn('update', 'c-btn-pri col-span-4 md:col-span-1 !flex-row !py-2.5 !text-[13px] md:!py-2')} onClick={update}>{icon('upgrade', 'update')}{u?.remoteVersion ? t('detail.updates.updateTo', { version: u.remoteVersion }) : t('detail.updates.update')}</button>}
            {safeHttpUrl(c.url) && <a className={btn()} href={safeHttpUrl(c.url)!} target="_blank" rel="noreferrer">{icon('open_in_new')}{t('detail.openWeb')}</a>}
            {!c.isSelf && (paused ? (
              isAdmin && <button type="button" className={btn('unpause')} onClick={() => act.runAction('unpause', { url: `${adminPath(c)}/unpause` })}>{icon('play_circle', 'unpause')}{t('quick.resume')}</button>
            ) : running ? (
              <>
                <button type="button" className={btn('restart')} onClick={() => act.runAction('restart', { url: `${userPath(c)}/restart` })}>{icon('restart_alt', 'restart')}{t('quick.restart')}</button>
                {isAdmin && <button type="button" className={btn('pause', hasUpdate ? 'max-md:!hidden' : '')} onClick={() => act.runAction('pause', { url: `${adminPath(c)}/pause` })}>{icon('pause', 'pause')}{t('menu.pause')}</button>}
                <button type="button" className={btn('stop')} onClick={() => ask({ title: t('quick.stopTitle', { name: c.name }), confirmLabel: t('quick.stop'), run: () => act.runAction('stop', { url: `${userPath(c)}/stop` }) })}>{icon('stop', 'stop')}{t('quick.stop')}</button>
              </>
            ) : (
              <button type="button" className={btn('start')} onClick={() => act.runAction('start', { url: `${userPath(c)}/start` })}>{icon('play_arrow', 'start')}{t('quick.start')}</button>
            ))}
            {isAdmin && !c.isSelf && (running || paused) && <button type="button" className={btn('kill', 'max-md:!hidden')} onClick={kill}>{icon('power_settings_new', 'kill')}{t('menu.forceStop')}</button>}
            {isAdmin && !c.isSelf && <button type="button" className={btn('', 'c-btn-dan max-md:!hidden')} onClick={() => setDel(true)}>{icon('delete')}{t('delete.confirm')}</button>}
            {isAdmin && !c.isSelf && (
              <span className="relative block min-w-0 md:!hidden">
                <button type="button" aria-label={t('detail.more')} className={btn('', 'w-full')} onClick={() => setMore(true)}>{icon('more_horiz')}{t('detail.more')}</button>
                {more && <ContainerMenu c={c} isAdmin={isAdmin} run={act.run} onClose={() => setMore(false)} onDelete={() => setDel(true)} onAsk={ask} />}
              </span>
            )}
          </div>
        )}
        </div>
        {(act.pending || act.msg) && <p role={act.msg ? 'alert' : 'status'} className={`text-sm ${act.msg ? 'text-error' : 'text-muted'}`}>{act.msg ?? t('list.moment')}</p>}
        <nav aria-label={t('detail.tabs.aria')} className="sub-tabs -mx-1 px-1">
          {tabs.map((tb) => (
            <button key={tb.id} type="button" aria-current={tab === tb.id ? 'page' : undefined} onClick={() => setParams(tb.id === 'resumen' ? {} : { tab: tb.id }, { replace: true })} className="page-tab">
              <span aria-hidden className="ms text-[18px]">{tb.icon}</span>
              {t(tb.labelKey)}
            </button>
          ))}
        </nav>
      </Card>
      {tab === 'resumen' && (c ? <Overview c={c} isAdmin={isAdmin} status={updateStatus.data} checking={checkNow.isPending} onCheck={() => checkNow.mutate()} onUpdate={update} /> : <Card><p className="text-sm text-muted">{t('detail.loading')}</p></Card>)}
      {tab === 'logs' && <Logs name={name} isAdmin={isAdmin} />}
      {tab === 'archivos' && <ContainerFilesTab name={name} />}
      {tab === 'terminal' && <TerminalTab name={name} />}
      {tab === 'configuracion' && <Config s={sheet.data} name={name} isAdmin={isAdmin} />}
      {tab === 'editar' && c && <Edit key={c.id} c={c} />}
      {del && c && <DeleteDialog c={c} onClose={() => setDel(false)} onDone={() => navigate('/docker/contenedores')} />}
      {dlg}
    </div>
    </HostContext.Provider>
  );
}
