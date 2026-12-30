import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, useConfirm } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';

export interface UptimeMonitorItem {
  id: string;
  name: string;
  url: string;
  kind?: 'http' | 'tcp';
  expectedKeyword?: string | null;
  retriesBeforeDown?: number;
  consecutiveFailures?: number;
  allowLan?: boolean;
  intervalSec: number;
  timeoutMs: number;
  enabled: boolean;
  lastStatus: 'up' | 'down' | 'pending';
  lastCode: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  sslDaysLeft: number | null;
  sslValidTo: number | null;
  lastCheckedAt: number | null;
  uptime24h: number | null;
  uptime30d?: number | null;
  recentChecks: Array<{ ok: boolean; statusCode: number | null; latencyMs: number | null; checkedAt: number }>;
}

interface ProbeTestResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
  sslDaysLeft: number | null;
}

function normalizeTargetInput(raw: string, kind: 'http' | 'tcp'): string {
  const s = raw.trim();
  if (!s) return s;
  if (kind === 'tcp') return /^tcp:\/\//i.test(s) ? s : `tcp://${s}`;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

function formatInterval(sec: number): string {
  if (sec < 60) return `${sec} s`;
  if (sec % 3600 === 0) return `${sec / 3600} h`;
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${sec} s`;
}

/** External HTTP/HTTPS services & TLS SSL certificate monitor page (Server › Monitors). */
export function ExternalMonitorsCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('server');
  const fmt = useFormat();
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();
  const q = useQuery({
    queryKey: ['server', 'monitors'],
    queryFn: () => api<{ monitors: UptimeMonitorItem[] }>('/server/monitors'),
    refetchInterval: 30_000,
  });

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<'http' | 'tcp'>('http');
  const [expectedKeyword, setExpectedKeyword] = useState('');
  const [retriesBeforeDown, setRetriesBeforeDown] = useState(2);
  const [allowLan, setAllowLan] = useState(false);
  const [intervalSec, setIntervalSec] = useState(60);
  const [timeoutMs, setTimeoutMs] = useState(8000);
  const [testRes, setTestRes] = useState<ProbeTestResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['server', 'monitors'] });

  const resetForm = () => {
    setName('');
    setUrl('');
    setKind('http');
    setExpectedKeyword('');
    setRetriesBeforeDown(2);
    setAllowLan(false);
    setIntervalSec(60);
    setTimeoutMs(8000);
    setAdding(false);
    setEditingId(null);
    setTestRes(null);
    setErr(null);
  };

  const testUrl = useMutation({
    mutationFn: () =>
      api<ProbeTestResult>('/admin/monitors/test', {
        method: 'POST',
        json: {
          url: normalizeTargetInput(url, kind),
          kind,
          expectedKeyword: kind === 'http' && expectedKeyword.trim() ? expectedKeyword.trim() : null,
          allowLan,
          timeoutMs,
        },
      }),
    onSuccess: (res) => {
      setErr(null);
      setTestRes(res);
    },
    onError: (e) => {
      setTestRes(null);
      setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError'));
    },
  });

  const saveMonitor = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        url: normalizeTargetInput(url, kind),
        kind,
        expectedKeyword: kind === 'http' && expectedKeyword.trim() ? expectedKeyword.trim() : null,
        retriesBeforeDown,
        allowLan,
        intervalSec,
        timeoutMs,
      };
      return editingId
        ? api(`/admin/monitors/${encodeURIComponent(editingId)}`, { method: 'PUT', json: payload })
        : api('/admin/monitors', { method: 'POST', json: payload });
    },
    onSuccess: () => {
      resetForm();
      void invalidate();
    },
    onError: (e) => setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError')),
  });

  const checkAll = useMutation({
    mutationFn: () => api('/admin/monitors/check-all', { method: 'POST' }),
    onSuccess: () => void invalidate(),
    onError: (e) => setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError')),
  });

  const checkNow = useMutation({
    mutationFn: async (id: string) => {
      setCheckingId(id);
      try {
        return await api(`/admin/monitors/${encodeURIComponent(id)}/check`, { method: 'POST' });
      } finally {
        setCheckingId((cur) => (cur === id ? null : cur));
      }
    },
    onSuccess: () => void invalidate(),
    onError: (e) => setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError')),
  });

  const toggle = useMutation({
    mutationFn: (m: UptimeMonitorItem) =>
      api(`/admin/monitors/${encodeURIComponent(m.id)}`, { method: 'PUT', json: { enabled: !m.enabled } }),
    onSuccess: () => void invalidate(),
    onError: (e) => setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/monitors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => void invalidate(),
    onError: (e) => setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError')),
  });

  const importProxy = useMutation({
    mutationFn: () => api<{ imported: number }>('/admin/monitors/import-proxy', { method: 'POST' }),
    onSuccess: (res) => {
      setErr(null);
      setImportNotice(
        res.imported > 0
          ? t('summary.monitors.importedProxy', { count: res.imported })
          : t('summary.monitors.importedProxyNone'),
      );
      void invalidate();
    },
    onError: (e) => {
      setImportNotice(null);
      setErr((e as ApiError).detail || (e as ApiError).message || t('summary.monitors.saveError'));
    },
  });

  const monitors = q.data?.monitors ?? [];
  const enabledList = monitors.filter((m) => m.enabled);
  const upCount = enabledList.filter((m) => m.lastStatus === 'up').length;
  const downCount = enabledList.filter((m) => m.lastStatus === 'down').length;

  const startEdit = (m: UptimeMonitorItem) => {
    setEditingId(m.id);
    setName(m.name);
    setUrl(m.url);
    setKind(m.kind === 'tcp' ? 'tcp' : 'http');
    setExpectedKeyword(m.expectedKeyword ?? '');
    setRetriesBeforeDown(m.retriesBeforeDown ?? 1);
    setAllowLan(Boolean(m.allowLan));
    setIntervalSec(m.intervalSec);
    setTimeoutMs(m.timeoutMs);
    setTestRes(null);
    setAdding(true);
    setErr(null);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    setErr(null);
    saveMonitor.mutate();
  };

  const intervalOptions = [30, 60, 300, 900];
  if (!intervalOptions.includes(intervalSec)) intervalOptions.push(intervalSec);
  intervalOptions.sort((a, b) => a - b);

  return (
    <Card className="!p-4 flex flex-col gap-3">
      {dlg}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span aria-hidden className="ms text-[19px] text-[var(--accent)]">language</span>
          <b className="text-[14.5px]">{t('summary.monitors.title')}</b>
          {enabledList.length > 0 && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums border ${
                downCount > 0
                  ? 'bg-red-500/15 text-red-400 border-red-500/30'
                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
              }`}
            >
              {upCount}/{enabledList.length} OK{downCount > 0 ? ` · ${downCount} DOWN` : ''}
            </span>
          )}
        </div>
        {isAdmin && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {monitors.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={checkAll.isPending}
                onClick={() => checkAll.mutate()}
              >
                <span aria-hidden className={`ms text-[16px] ${checkAll.isPending ? 'animate-spin' : ''}`}>
                  {checkAll.isPending ? 'progress_activity' : 'refresh'}
                </span>
                {checkAll.isPending ? t('summary.monitors.checkingAll') : t('summary.monitors.checkAll')}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={importProxy.isPending}
              onClick={() => {
                setImportNotice(null);
                importProxy.mutate();
              }}
            >
              <span aria-hidden className={`ms text-[16px] ${importProxy.isPending ? 'animate-spin' : ''}`}>
                {importProxy.isPending ? 'progress_activity' : 'sync'}
              </span>
              {importProxy.isPending ? t('summary.monitors.importingProxy') : t('summary.monitors.importProxy')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => (adding ? resetForm() : setAdding(true))}
            >
              <span aria-hidden className="ms text-[16px]">{adding ? 'close' : 'add'}</span>
              {adding ? t('summary.monitors.cancel') : t('summary.monitors.add')}
            </Button>
          </div>
        )}
      </div>
      {importNotice && <p className="text-xs text-ok font-medium m-0">{importNotice}</p>}

      {isAdmin && adding && (
        <form onSubmit={onSubmit} className="rounded-xl bg-surface-2 border border-border p-3.5 flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[auto_1fr_1.5fr_auto_auto] gap-2.5">
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('summary.monitors.kindLabel')}</span>
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as 'http' | 'tcp');
                  setTestRes(null);
                }}
                className="h-9 rounded-lg bg-surface border border-border px-2 text-xs text-ink"
              >
                <option value="http">{t('summary.monitors.kindHttp')}</option>
                <option value="tcp">{t('summary.monitors.kindTcp')}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('summary.monitors.nameLabel')}</span>
              <input
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('summary.monitors.namePlaceholder')}
                className="h-9 rounded-lg bg-surface border border-border px-2.5 text-xs text-ink"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{kind === 'tcp' ? t('summary.monitors.targetTcpLabel') : 'URL'}</span>
              <input
                type="text"
                required
                maxLength={500}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setTestRes(null);
                }}
                placeholder={kind === 'tcp' ? t('summary.monitors.targetTcpPlaceholder') : 'https://vigiarr.example.com'}
                className="h-9 rounded-lg bg-surface border border-border px-2.5 text-xs font-mono text-ink"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('summary.monitors.interval')}</span>
              <select
                value={intervalSec}
                onChange={(e) => setIntervalSec(Number(e.target.value))}
                className="h-9 rounded-lg bg-surface border border-border px-2 text-xs text-ink"
              >
                {intervalOptions.map((sec) => (
                  <option key={sec} value={sec}>{formatInterval(sec)}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('summary.monitors.timeout')}</span>
              <select
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="h-9 rounded-lg bg-surface border border-border px-2 text-xs text-ink"
              >
                <option value={5000}>5 s</option>
                <option value={8000}>8 s</option>
                <option value={15000}>15 s</option>
                <option value={30000}>30 s</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            {kind === 'http' && (
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('summary.monitors.keywordLabel')}</span>
                <input
                  type="text"
                  maxLength={200}
                  value={expectedKeyword}
                  onChange={(e) => setExpectedKeyword(e.target.value)}
                  placeholder={t('summary.monitors.keywordPlaceholder')}
                  className="h-9 rounded-lg bg-surface border border-border px-2.5 text-xs font-mono text-ink"
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('summary.monitors.retriesLabel')}</span>
              <select
                value={retriesBeforeDown}
                onChange={(e) => setRetriesBeforeDown(Number(e.target.value))}
                className="h-9 rounded-lg bg-surface border border-border px-2 text-xs text-ink"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 h-9 text-xs text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={allowLan}
                onChange={(e) => setAllowLan(e.target.checked)}
              />
              <span>{t('summary.monitors.allowLan')}</span>
            </label>
          </div>
          {testRes && (
            <div
              className={`rounded-lg px-3 py-2 text-xs border flex items-center gap-2 flex-wrap ${
                testRes.ok
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                  : 'bg-red-500/10 border-red-500/30 text-red-400'
              }`}
            >
              <span aria-hidden className="ms text-[16px]">{testRes.ok ? 'check_circle' : 'error'}</span>
              <b>{testRes.ok ? 'OK' : 'DOWN'}</b>
              {testRes.statusCode != null && <span className="font-mono">HTTP {testRes.statusCode}</span>}
              <span className="font-mono">{testRes.latencyMs} ms</span>
              {testRes.sslDaysLeft != null && (
                <span className="font-mono">
                  {testRes.sslDaysLeft <= 0 ? t('summary.monitors.sslExpired') : `SSL ${testRes.sslDaysLeft}d`}
                </span>
              )}
              {!testRes.ok && testRes.error && <span>· {testRes.error}</span>}
            </div>
          )}
          {err && <ErrorText>{err}</ErrorText>}
          <div className="flex justify-end gap-2 flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!url.trim() || testUrl.isPending}
              onClick={() => testUrl.mutate()}
            >
              <span aria-hidden className={`ms text-[16px] ${testUrl.isPending ? 'animate-spin' : ''}`}>
                {testUrl.isPending ? 'progress_activity' : 'network_check'}
              </span>
              {testUrl.isPending ? t('summary.monitors.testing') : t('summary.monitors.testUrl')}
            </Button>
            {editingId && (
              <Button type="button" size="sm" variant="ghost" onClick={resetForm}>
                {t('summary.monitors.cancel')}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={saveMonitor.isPending}>
              {saveMonitor.isPending ? t('summary.monitors.saving') : t('summary.monitors.save')}
            </Button>
          </div>
        </form>
      )}
      {!adding && err && <ErrorText>{err}</ErrorText>}

      {monitors.length === 0 ? (
        <p className="c-sub !text-[12.5px]">
          {isAdmin ? t('summary.monitors.empty') : t('summary.monitors.emptyFamily')}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {monitors.map((m) => {
            const isUp = m.lastStatus === 'up';
            const isDown = m.lastStatus === 'down';
            const dotColor = !m.enabled ? '#71717a' : isUp ? 'var(--ok, #10b981)' : isDown ? '#ef4444' : '#f59e0b';
            const statusLabel = !m.enabled
              ? t('summary.monitors.status.paused')
              : isUp
              ? t('summary.monitors.status.up')
              : isDown
              ? t('summary.monitors.status.down')
              : t('summary.monitors.status.pending');
            const statusBadgeCls = !m.enabled
              ? 'bg-surface border-border text-muted'
              : isUp
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400'
              : isDown
              ? 'bg-red-500/15 border-red-500/30 text-red-400'
              : 'bg-amber-500/15 border-amber-500/30 text-amber-400';
            const sslTone =
              m.sslDaysLeft == null
                ? ''
                : m.sslDaysLeft <= 3
                ? 'bg-red-500/15 text-red-400 border-red-500/30'
                : m.sslDaysLeft <= 14
                ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
            const isExpanded = expandedId === m.id;

            return (
              <div
                key={m.id}
                className={`rounded-xl border border-border bg-surface-2/60 px-3 py-2.5 flex flex-col gap-2 ${!m.enabled ? 'opacity-65' : ''}`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${isDown && m.enabled ? 'animate-pulse' : ''}`}
                      style={{ background: dotColor }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {m.kind === 'tcp' ? (
                          <span className="text-[13px] font-bold text-ink truncate">{m.name}</span>
                        ) : (
                          <a
                            href={m.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[13px] font-bold text-ink hover:text-[var(--accent)] truncate no-underline"
                          >
                            {m.name}
                          </a>
                        )}
                        <span className="px-1.5 py-0.5 rounded-md border border-border bg-surface text-[10px] font-mono font-bold uppercase text-muted">
                          {m.kind === 'tcp' ? 'TCP' : 'HTTP'}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold uppercase tracking-wide ${statusBadgeCls}`}>
                          {statusLabel}
                        </span>
                        {m.uptime30d != null && (
                          <span className="px-1.5 py-0.5 rounded-md border border-border bg-surface text-[10px] font-mono font-semibold tabular-nums text-muted">
                            {t('summary.monitors.uptime30d')} {m.uptime30d}%
                          </span>
                        )}
                        {m.lastCode != null && (
                          <span className="text-[10.5px] font-mono text-muted tabular-nums">HTTP {m.lastCode}</span>
                        )}
                        {m.lastLatencyMs != null && isUp && (
                          <span className="text-[11px] font-mono text-muted tabular-nums">{m.lastLatencyMs} ms</span>
                        )}
                        {isDown && m.lastError && (
                          <span className="text-[11px] font-semibold text-red-400 truncate">{m.lastError}</span>
                        )}
                        {m.sslDaysLeft != null && (
                          <span
                            title={m.sslValidTo ? t('summary.monitors.sslExpiresAt', { date: fmt.dateTime(m.sslValidTo) }) : undefined}
                            className={`px-1.5 py-0.5 rounded-md border text-[10.5px] font-mono font-semibold tabular-nums ${sslTone}`}
                          >
                            {m.sslDaysLeft <= 0 ? t('summary.monitors.sslExpired') : `SSL ${m.sslDaysLeft}d`}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-muted truncate flex items-center gap-1.5 flex-wrap mt-0.5">
                        <span className="truncate">{m.url}</span>
                        <span>· {formatInterval(m.intervalSec)}</span>
                        {m.lastCheckedAt && <span>· {fmt.dateTime(m.lastCheckedAt)}</span>}
                      </div>
                    </div>
                  </div>

                  {/* 24h uptime % + 24 recent check bars + actions */}
                  <div className="flex items-center gap-2.5 shrink-0 justify-between sm:justify-end">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : m.id)}
                      title={t('summary.monitors.historyToggle')}
                      className="flex items-center gap-2 bg-transparent border-0 p-0 cursor-pointer"
                    >
                      {m.recentChecks.length > 0 && (
                        <div className="flex items-center gap-[2px]">
                          {m.recentChecks.slice(-24).map((c, idx) => (
                            <span
                              key={`${c.checkedAt}-${idx}`}
                              className={`w-[3.5px] h-4 rounded-full ${c.ok ? 'bg-emerald-500/80' : 'bg-red-500'}`}
                              title={`${fmt.dateTime(c.checkedAt)} · ${c.ok ? 'OK' : 'DOWN'}${c.statusCode ? ` (HTTP ${c.statusCode})` : ''}${c.latencyMs ? ` · ${c.latencyMs} ms` : ''}`}
                            />
                          ))}
                        </div>
                      )}
                      {m.uptime24h != null && (
                        <span className="text-[11.5px] font-mono font-bold tabular-nums text-ink min-w-[44px] text-right">
                          {m.uptime24h}%
                        </span>
                      )}
                      {m.recentChecks.length > 0 && (
                        <span aria-hidden className="ms text-[16px] text-muted">
                          {isExpanded ? 'expand_less' : 'expand_more'}
                        </span>
                      )}
                    </button>

                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => checkNow.mutate(m.id)}
                          disabled={checkingId === m.id}
                          title={t('summary.monitors.checkNow')}
                          aria-label={t('summary.monitors.checkNow')}
                          className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-ink hover:bg-surface cursor-pointer disabled:opacity-40"
                        >
                          <span aria-hidden className={`ms text-[16px] ${checkingId === m.id ? 'animate-spin' : ''}`}>refresh</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(m)}
                          title={t('summary.monitors.edit')}
                          aria-label={t('summary.monitors.edit')}
                          className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-ink hover:bg-surface cursor-pointer"
                        >
                          <span aria-hidden className="ms text-[16px]">edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggle.mutate(m)}
                          title={m.enabled ? t('summary.monitors.pause') : t('summary.monitors.resume')}
                          aria-label={m.enabled ? t('summary.monitors.pause') : t('summary.monitors.resume')}
                          className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-ink hover:bg-surface cursor-pointer"
                        >
                          <span aria-hidden className="ms text-[16px]">{m.enabled ? 'pause' : 'play_arrow'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            ask({
                              title: t('summary.monitors.deleteConfirmTitle', { name: m.name }),
                              message: m.url,
                              confirmLabel: t('summary.monitors.delete'),
                              danger: true,
                              run: () => remove.mutate(m.id),
                            })
                          }
                          title={t('summary.monitors.delete')}
                          aria-label={t('summary.monitors.delete')}
                          className="w-7 h-7 rounded-lg grid place-items-center text-red-400 hover:bg-red-500/15 cursor-pointer"
                        >
                          <span aria-hidden className="ms text-[16px]">delete</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {isExpanded && m.recentChecks.length > 0 && (
                  <div className="pt-2 border-t border-border/70 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-[11px] font-mono">
                    {[...m.recentChecks].reverse().slice(0, 12).map((c, idx) => (
                      <div key={`${c.checkedAt}-${idx}`} className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-surface border border-border/60">
                        <span className="flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full ${c.ok ? 'bg-emerald-500' : 'bg-red-500'}`} />
                          <span className="text-muted">{fmt.dateTime(c.checkedAt)}</span>
                        </span>
                        <span className={c.ok ? 'text-ink' : 'text-red-400'}>
                          {c.statusCode ? `HTTP ${c.statusCode}` : c.ok ? 'OK' : 'ERR'}
                          {c.latencyMs != null ? ` · ${c.latencyMs}ms` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
