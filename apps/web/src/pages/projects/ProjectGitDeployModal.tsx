import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type ApiError } from '../../api';
import { Button, ErrorText, Field, errorText, useConfirm } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';
import { useActivityFeed } from '../../activity/useActivity';

export interface ProjectDeployConfig {
  projectId: string;
  projectName: string;
  repoUrl: string;
  branch: string;
  strategy: 'git_compose' | 'registry_image';
  hasToken: boolean;
  registryUser: string | null;
  webhookEnabled: boolean;
  webhookSecret: string;
  pollMode: 'off' | 'watch' | 'scheduled';
  pollMinutes: number | null;
  pollHours: number | null;
  buildOnDeploy: boolean;
  lastCommit: string | null;
  lastCommitMessage: string | null;
  lastCheckedAt: number | null;
  lastDeployedAt: number | null;
  lastStatus: 'running' | 'passed' | 'failed' | null;
  lastError: string | null;
}

export interface ProjectDeployRun {
  id: number;
  trigger: 'manual' | 'webhook' | 'watch' | 'scheduled';
  by: string | null;
  commitSha: string | null;
  commitMessage: string | null;
  status: 'running' | 'passed' | 'failed';
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  log: string | null;
}

export interface QueuedDeployItem {
  projectId: string;
  projectName: string;
  trigger: 'manual' | 'webhook' | 'watch' | 'scheduled';
  by: string | null;
  commitSha?: string | null;
  commitMessage?: string | null;
  queuedAt: number;
}

export interface GitDeployResponse {
  projectId: string;
  config: ProjectDeployConfig | null;
  runs: ProjectDeployRun[];
  queued?: QueuedDeployItem | null;
  publicUrl?: string | null;
  defaults: { watchMinutes: number; autoHours: number };
}

const sel = 'h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm text-ink';

export function ProjectGitDeployModal({
  projectName,
  onClose,
}: {
  projectName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('projects');
  const fmt = useFormat();
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();
  const activity = useActivityFeed();

  const [justQueued, setJustQueued] = useState(false);

  const q = useQuery({
    queryKey: ['admin', 'project-git-deploy', projectName],
    queryFn: () => api<GitDeployResponse>(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy`),
    refetchInterval: (query) =>
      query.state.data?.config?.lastStatus === 'running' || Boolean(query.state.data?.queued) || justQueued ? 2000 : false,
  });

  const activeRun = activity.running.find(
    (a) => (a.kind === 'project_deploy' || a.kind === 'rollback') && a.target === `project:${projectName}`,
  );
  const queuedItem = q.data?.queued ?? null;

  const cancelQueued = useMutation({
    mutationFn: () =>
      api(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy/queue`, { method: 'DELETE' }),
    onSuccess: () => void invalidate(),
  });

  useEffect(() => {
    if (justQueued && q.data?.config?.lastStatus && q.data.config.lastStatus !== 'running') {
      setJustQueued(false);
    }
  }, [justQueued, q.data?.config?.lastStatus]);

  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [strategy, setStrategy] = useState<'git_compose' | 'registry_image'>('git_compose');
  const [registryUser, setRegistryUser] = useState('');
  const [token, setToken] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [webhookEnabled, setWebhookEnabled] = useState(true);
  const [pollMode, setPollMode] = useState<'off' | 'watch' | 'scheduled'>('off');
  const [pollMinutes, setPollMinutes] = useState<string>('');
  const [pollHours, setPollHours] = useState<string>('');
  const [buildOnDeploy, setBuildOnDeploy] = useState(true);
  const [copied, setCopied] = useState<'url' | 'secret' | 'curl' | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [openLogId, setOpenLogId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ ok?: string; err?: string }>({});
  const initKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    const c = q.data?.config;
    if (!c) return;
    const key = `${c.projectId}:${c.repoUrl}:${c.branch}:${c.strategy}:${c.pollMode}:${c.webhookEnabled}`;
    if (initKeyRef.current === key) return;
    initKeyRef.current = key;
    setRepoUrl(c.repoUrl);
    setBranch(c.branch);
    setStrategy(c.strategy);
    setRegistryUser(c.registryUser ?? '');
    setWebhookEnabled(c.webhookEnabled);
    setPollMode(c.pollMode);
    setPollMinutes(c.pollMinutes != null ? String(c.pollMinutes) : '');
    setPollHours(c.pollHours != null ? String(c.pollHours) : '');
    setBuildOnDeploy(c.buildOnDeploy);
    setToken('');
    setClearToken(false);
  }, [q.data?.config]);

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['admin', 'project-git-deploy', projectName] }),
      qc.invalidateQueries({ queryKey: ['admin', 'projects', projectName] }),
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] }),
      qc.invalidateQueries({ queryKey: ['admin', 'projects-deploys'] }),
    ]);

  const save = useMutation({
    mutationFn: () =>
      api(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy`, {
        method: 'PUT',
        json: {
          repoUrl: repoUrl.trim(),
          branch: branch.trim() || 'main',
          strategy,
          registryUser: registryUser.trim() || null,
          ...(clearToken ? { token: null } : token.trim() ? { token: token.trim() } : {}),
          webhookEnabled,
          pollMode,
          pollMinutes: pollMode === 'watch' && pollMinutes.trim() ? Number(pollMinutes) : null,
          pollHours: pollMode === 'scheduled' && pollHours.trim() ? Number(pollHours) : null,
          buildOnDeploy,
        },
      }),
    onSuccess: async () => {
      initKeyRef.current = null;
      setToken('');
      setClearToken(false);
      setFeedback({ ok: t('detail.git.saved') });
      await invalidate();
    },
    onError: (e) => setFeedback({ err: errorText((e as ApiError).code) || (e as ApiError).message || t('detail.git.failed') }),
  });

  const runNow = useMutation({
    mutationFn: () =>
      api<{ status: string; started?: boolean; error?: string }>(
        `/admin/projects/${encodeURIComponent(projectName)}/git-deploy/run`,
        {
          method: 'POST',
          json: { async: true },
        },
      ),
    onSuccess: async (res) => {
      if (res.status === 'queued') {
        setJustQueued(true);
        setFeedback({});
      } else {
        setFeedback(res.status === 'failed' ? { err: res.error || t('detail.git.failed') } : { ok: t('detail.git.deployed') });
      }
      await invalidate();
    },
    onError: async (e) => {
      setFeedback({ err: (e as ApiError).detail || errorText((e as ApiError).code) || t('detail.git.failed') });
      await invalidate();
    },
  });

  const rollbackTo = useMutation({
    mutationFn: (commitSha: string) =>
      api<{ status: string; commitSha: string; error?: string }>(
        `/admin/projects/${encodeURIComponent(projectName)}/git-deploy/rollback`,
        {
          method: 'POST',
          json: { commitSha },
        },
      ),
    onSuccess: async (res) => {
      setFeedback(
        res.status === 'passed'
          ? { ok: t('detail.git.rolledBack', { sha: res.commitSha.slice(0, 7) }) }
          : { err: res.error || t('detail.git.failed') },
      );
      await invalidate();
    },
    onError: async (e) => {
      setFeedback({ err: (e as ApiError).detail || errorText((e as ApiError).code) || t('detail.git.failed') });
      await invalidate();
    },
  });

  const rotateSecret = useMutation({
    mutationFn: () =>
      api(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy/regenerate-secret`, {
        method: 'POST',
      }),
    onSuccess: async () => {
      setFeedback({ ok: t('detail.git.secretRotated') });
      await invalidate();
    },
    onError: (e) => setFeedback({ err: errorText((e as ApiError).code) || t('detail.git.failed') }),
  });

  const removeCfg = useMutation({
    mutationFn: () =>
      api(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      initKeyRef.current = null;
      setRepoUrl('');
      setFeedback({ ok: t('detail.git.unlinked') });
      await invalidate();
    },
    onError: (e) => setFeedback({ err: errorText((e as ApiError).code) || t('detail.git.failed') }),
  });

  const cfg = q.data?.config;
  const runs = q.data?.runs ?? [];
  const defaults = q.data?.defaults ?? { watchMinutes: 2, autoHours: 6 };
  const rawOrigin = q.data?.publicUrl || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8080');
  const origin = rawOrigin.replace(/\/+$/, '');
  const webhookUrl = cfg ? `${origin}/api/deploy/webhook/${cfg.projectId}` : '';
  const curlSnippet = cfg
    ? `curl -fsSL -X POST "${webhookUrl}?sync=1" -H "Authorization: Bearer ${cfg.webhookSecret}"`
    : '';

  const copyText = async (text: string, which: 'url' | 'secret' | 'curl') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      /* ignore */
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('detail.git.title')}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-surface text-ink border border-border rounded-card p-5 flex flex-col gap-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="ms text-[22px] text-[var(--accent)]">deployed_code_update</span>
            <div>
              <h3 className="font-title text-lg font-bold leading-tight">{t('detail.git.title')}</h3>
              <p className="text-xs text-muted">{t('detail.git.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('detail.git.close')}
            className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 border border-border grid place-items-center text-muted hover:text-ink cursor-pointer"
          >
            <span aria-hidden className="ms text-[18px]">close</span>
          </button>
        </div>

        {/* Status summary when configured */}
        {cfg && (
          <div className="rounded-2xl bg-surface-2 border border-border p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-full bg-surface border border-border">
                  {cfg.branch}
                </span>
                {cfg.lastCommit && (
                  <span className="text-xs font-mono text-muted">
                    {cfg.lastCommit.slice(0, 7)}
                  </span>
                )}
                {cfg.lastStatus && (
                  <span className={`s-pill ${cfg.lastStatus === 'failed' ? 's-pill-bad' : cfg.lastStatus === 'running' ? 's-pill-warn' : ''}`}>
                    {t(`detail.git.status.${cfg.lastStatus}`)}
                  </span>
                )}
              </div>
              {cfg.lastCommitMessage && (
                <span className="text-xs text-ink truncate max-w-md">{cfg.lastCommitMessage}</span>
              )}
              {cfg.lastDeployedAt && (
                <span className="text-[11px] text-muted">
                  {t('detail.git.lastDeployed', { date: fmt.dateTime(cfg.lastDeployedAt) })}
                </span>
              )}
            </div>
            <Button
              size="sm"
              disabled={runNow.isPending || cfg.lastStatus === 'running'}
              onClick={() => {
                setFeedback({});
                runNow.mutate();
              }}
            >
              <span aria-hidden className={`ms text-[17px] ${runNow.isPending || cfg.lastStatus === 'running' ? 'animate-spin' : ''}`}>
                {runNow.isPending || cfg.lastStatus === 'running' ? 'progress_activity' : 'rocket_launch'}
              </span>
              {t('detail.git.deployNow')}
            </Button>
          </div>
        )}

        {/* Live running / queued progress inside modal */}
        {(activeRun || cfg?.lastStatus === 'running' || justQueued || queuedItem) && (
          <div className="rounded-2xl border border-sky-500/30 bg-sky-500/[0.04] p-3 flex flex-col gap-2">
            {(activeRun || cfg?.lastStatus === 'running' || justQueued) && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-sky-400">
                  <span aria-hidden className="ms text-[16px] animate-spin">progress_activity</span>
                  <span>{t('deploys.queueRunning')}</span>
                  {activeRun?.startedAt && (
                    <span className="ml-auto text-[11px] font-normal text-muted tabular-nums">
                      {fmt.dateTime(activeRun.startedAt)}
                    </span>
                  )}
                </div>
                {activeRun?.steps && activeRun.steps.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] pl-6">
                    {activeRun.steps.map((st, idx) => {
                      const isLast = idx === activeRun.steps!.length - 1;
                      return (
                        <span
                          key={`${st.at}-${idx}`}
                          className={`inline-flex items-center gap-1 ${isLast ? 'text-sky-400 font-medium' : 'text-muted'}`}
                        >
                          <span aria-hidden className={`ms text-[13px] ${isLast ? 'animate-spin' : 'text-emerald-400'}`}>
                            {isLast ? 'progress_activity' : 'check_circle'}
                          </span>
                          <span>{st.label}</span>
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <span className="text-[11.5px] text-muted pl-6">{t('deploys.starting')}</span>
                )}
              </div>
            )}
            {queuedItem && (
              <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-border/60 text-xs">
                <div className="flex items-center gap-1.5 text-amber-400">
                  <span aria-hidden className="ms text-[15px]">schedule</span>
                  <b>{t('deploys.queueWaiting')}</b>
                  <span className="text-muted">· {t('deploys.queueWaitingHint')}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={cancelQueued.isPending}
                  onClick={() => cancelQueued.mutate()}
                >
                  {t('deploys.cancelQueue')}
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Configuration form */}
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            setFeedback({});
            if (repoUrl.trim()) save.mutate();
          }}
        >
          <div className="grid gap-3 md:grid-cols-[1fr_160px]">
            <Field
              label={t('detail.git.repoUrl')}
              placeholder="https://git.example.com/user/my-app.git"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              required
            />
            <Field
              label={t('detail.git.branch')}
              placeholder="main"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              required
            />
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm flex flex-col gap-1">
              <span className="text-muted text-xs">{t('detail.git.strategy')}</span>
              <select
                className={sel}
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as 'git_compose' | 'registry_image')}
              >
                <option value="git_compose">{t('detail.git.strategies.gitCompose')}</option>
                <option value="registry_image">{t('detail.git.strategies.registryImage')}</option>
              </select>
            </label>
            {strategy === 'git_compose' && (
              <label className="text-sm flex items-center gap-2 self-end h-9 cursor-pointer">
                <input
                  type="checkbox"
                  checked={buildOnDeploy}
                  onChange={(e) => setBuildOnDeploy(e.target.checked)}
                  className="accent-[var(--selected-bg)]"
                />
                <span className="text-ink text-xs font-medium">{t('detail.git.buildOnDeploy')}</span>
              </label>
            )}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <Field
              label={t('detail.git.user')}
              placeholder={t('detail.git.userPlaceholder')}
              value={registryUser}
              onChange={(e) => setRegistryUser(e.target.value)}
            />
            <div className="flex flex-col gap-1">
              <Field
                label={cfg?.hasToken && !clearToken ? t('detail.git.tokenSaved') : t('detail.git.token')}
                type="password"
                placeholder={cfg?.hasToken && !clearToken ? '••••••••••••' : t('detail.git.tokenPlaceholder')}
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (clearToken) setClearToken(false);
                }}
              />
              {cfg?.hasToken && !clearToken && (
                <button
                  type="button"
                  onClick={() => setClearToken(true)}
                  className="text-[11px] text-muted hover:text-error self-start cursor-pointer"
                >
                  {t('detail.git.clearToken')}
                </button>
              )}
            </div>
          </div>

          {/* Polling mode: Off / Watch (Development) / Scheduled (Automatic) */}
          <div className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-3">
            <div>
              <b className="text-[13.5px]">{t('detail.git.polling.title')}</b>
              <p className="text-xs text-muted mt-0.5">{t('detail.git.polling.hint')}</p>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {([
                { id: 'off', icon: 'pause_circle', key: 'off' },
                { id: 'watch', icon: 'bolt', key: 'watch' },
                { id: 'scheduled', icon: 'schedule', key: 'scheduled' },
              ] as const).map((opt) => (
                <label
                  key={opt.id}
                  className={`flex flex-col gap-1.5 p-3 rounded-xl border cursor-pointer transition-all ${
                    pollMode === opt.id
                      ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]'
                      : 'border-border bg-surface'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-bold">
                      <span aria-hidden className="ms text-[17px] text-[var(--accent)]">{opt.icon}</span>
                      {t(`detail.git.polling.${opt.key}.label`)}
                    </span>
                    <input
                      type="radio"
                      name="pollMode"
                      value={opt.id}
                      checked={pollMode === opt.id}
                      onChange={() => setPollMode(opt.id)}
                      className="accent-[var(--selected-bg)]"
                    />
                  </div>
                  <span className="text-[11px] text-muted leading-snug">
                    {t(`detail.git.polling.${opt.key}.note`, {
                      minutes: defaults.watchMinutes,
                      hours: defaults.autoHours,
                    })}
                  </span>
                </label>
              ))}
            </div>

            {pollMode === 'watch' && (
              <label className="text-xs flex flex-wrap items-center gap-2">
                <span className="text-muted">{t('detail.git.polling.customMinutes')}</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  placeholder={String(defaults.watchMinutes)}
                  value={pollMinutes}
                  onChange={(e) => setPollMinutes(e.target.value)}
                  className="h-8 w-20 rounded-lg bg-surface border border-border px-2 text-xs text-ink font-mono"
                />
                <span className="text-muted">{t('detail.git.polling.minutesUnit')}</span>
              </label>
            )}
            {pollMode === 'scheduled' && (
              <label className="text-xs flex flex-wrap items-center gap-2">
                <span className="text-muted">{t('detail.git.polling.customHours')}</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  placeholder={String(defaults.autoHours)}
                  value={pollHours}
                  onChange={(e) => setPollHours(e.target.value)}
                  className="h-8 w-20 rounded-lg bg-surface border border-border px-2 text-xs text-ink font-mono"
                />
                <span className="text-muted">{t('detail.git.polling.hoursUnit')}</span>
              </label>
            )}
          </div>

          {/* Webhook section */}
          <div className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-2.5">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <b className="text-[13.5px] block">{t('detail.git.webhook.title')}</b>
                <span className="text-xs text-muted">{t('detail.git.webhook.hint')}</span>
              </div>
              <input
                type="checkbox"
                checked={webhookEnabled}
                onChange={(e) => setWebhookEnabled(e.target.checked)}
                className="w-4 h-4 accent-[var(--selected-bg)]"
              />
            </label>

            {!cfg && webhookEnabled && (
              <p className="text-xs text-muted pt-2 border-t border-border">{t('detail.git.webhook.saveFirst')}</p>
            )}

            {cfg && webhookEnabled && (
              <div className="flex flex-col gap-2 pt-2 border-t border-border text-xs">
                {/^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(webhookUrl) && (
                  <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 px-2.5 py-1.5 text-[11px]">
                    {t('detail.git.webhook.lanWarning')}
                  </div>
                )}
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <span className="text-muted w-full sm:w-16 shrink-0">URL</span>
                  <code className="flex-1 min-w-0 truncate bg-surface border border-border rounded-lg px-2.5 py-1.5 font-mono text-[11px]">
                    {webhookUrl}
                  </code>
                  <Button type="button" size="sm" variant="ghost" onClick={() => copyText(webhookUrl, 'url')}>
                    {copied === 'url' ? t('detail.git.copied') : t('detail.git.copy')}
                  </Button>
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <span className="text-muted w-full sm:w-16 shrink-0">{t('detail.git.webhook.secret')}</span>
                  <code className="flex-1 min-w-0 truncate bg-surface border border-border rounded-lg px-2.5 py-1.5 font-mono text-[11px]">
                    {showSecret ? cfg.webhookSecret : '••••••••••••••••••••••••'}
                  </code>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowSecret((v) => !v)}
                      aria-label={showSecret ? t('detail.git.webhook.hideSecret') : t('detail.git.webhook.showSecret')}
                    >
                      <span aria-hidden className="ms text-[16px]">{showSecret ? 'visibility_off' : 'visibility'}</span>
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => copyText(cfg.webhookSecret, 'secret')}>
                      {copied === 'secret' ? t('detail.git.copied') : t('detail.git.copy')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rotateSecret.isPending}
                      onClick={() =>
                        ask({
                          title: t('detail.git.webhook.rotateTitle'),
                          message: t('detail.git.webhook.rotateConfirm'),
                          confirmLabel: t('detail.git.webhook.rotateTitle'),
                          danger: true,
                          run: () => rotateSecret.mutate(),
                        })
                      }
                      title={t('detail.git.webhook.rotateTitle')}
                    >
                      <span aria-hidden className="ms text-[16px]">refresh</span>
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <span className="text-muted w-full sm:w-16 shrink-0">CI curl</span>
                  <code className="flex-1 min-w-0 truncate bg-surface border border-border rounded-lg px-2.5 py-1.5 font-mono text-[11px]">
                    {curlSnippet}
                  </code>
                  <Button type="button" size="sm" variant="ghost" onClick={() => copyText(curlSnippet, 'curl')}>
                    {copied === 'curl' ? t('detail.git.copied') : t('detail.git.copy')}
                  </Button>
                </div>
                <div className="mt-1 rounded-xl bg-surface border border-border p-3 flex flex-col gap-1 text-[11.5px] leading-relaxed text-muted">
                  <div className="flex items-center gap-1.5 font-semibold text-ink">
                    <span aria-hidden className="ms text-[15px]">info</span>
                    {t('detail.git.webhook.setupTitle')}
                  </div>
                  <ol className="list-decimal list-inside space-y-0.5">
                    <li>{t('detail.git.webhook.setupStep1')}</li>
                    <li>{t('detail.git.webhook.setupStep2')}</li>
                    <li>
                      {strategy === 'registry_image'
                        ? t('detail.git.webhook.setupStep3Registry', { branch: branch || 'main' })
                        : t('detail.git.webhook.setupStep3Git', { branch: branch || 'main' })}
                    </li>
                  </ol>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap pt-1">
            <Button size="sm" type="submit" disabled={!repoUrl.trim() || save.isPending}>
              {t('detail.git.save')}
            </Button>
            {cfg && (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={removeCfg.isPending}
                onClick={() =>
                  ask({
                    title: t('detail.git.unlink'),
                    message: t('detail.git.unlinkConfirm'),
                    confirmLabel: t('detail.git.unlink'),
                    danger: true,
                    run: () => removeCfg.mutate(),
                  })
                }
              >
                {t('detail.git.unlink')}
              </Button>
            )}
            {dlg}
            {feedback.ok && <span className="text-xs text-ok font-medium">{feedback.ok}</span>}
            {feedback.err && <ErrorText>{feedback.err}</ErrorText>}
          </div>
        </form>

        {/* Deploy history */}
        {runs.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <b className="text-[13.5px]">{t('detail.git.history')}</b>
            <div className="flex flex-col gap-1.5">
              {runs.map((r) => (
                <div key={r.id} className="rounded-xl border border-border bg-surface-2 px-3 py-2 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`s-pill ${r.status === 'failed' ? 's-pill-bad' : r.status === 'running' ? 's-pill-warn' : ''}`}>
                        {t(`detail.git.status.${r.status}`)}
                      </span>
                      <span className="font-mono text-muted">{t(`detail.git.triggers.${r.trigger}`)}</span>
                      {r.commitSha && <code className="font-mono text-[11px]">{r.commitSha.slice(0, 7)}</code>}
                      {r.commitMessage && <span className="truncate text-ink max-w-xs">{r.commitMessage}</span>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px] text-muted">
                      <span>{fmt.dateTime(r.startedAt)}</span>
                      {cfg?.strategy === 'git_compose' &&
                        r.status === 'passed' &&
                        r.commitSha &&
                        r.commitSha !== cfg.lastCommit &&
                        cfg.lastStatus !== 'running' && (
                          <button
                            type="button"
                            disabled={rollbackTo.isPending}
                            onClick={() =>
                              ask({
                                title: t('detail.git.rollbackTitle', { sha: r.commitSha!.slice(0, 7) }),
                                message: t('detail.git.rollbackConfirm', { sha: r.commitSha!.slice(0, 7) }),
                                confirmLabel: t('detail.git.rollback'),
                                run: () => rollbackTo.mutate(r.commitSha!),
                              })
                            }
                            className="text-amber-500 font-semibold hover:underline cursor-pointer disabled:opacity-50"
                          >
                            {t('detail.git.rollback')}
                          </button>
                        )}
                      {(r.log || r.error) && (
                        <button
                          type="button"
                          onClick={() => setOpenLogId(openLogId === r.id ? null : r.id)}
                          className="text-[var(--accent)] font-semibold cursor-pointer"
                        >
                          {openLogId === r.id ? t('detail.git.hideLog') : t('detail.git.viewLog')}
                        </button>
                      )}
                    </div>
                  </div>
                  {r.error && <p className="text-xs text-error">{r.error}</p>}
                  {openLogId === r.id && r.log && (
                    <pre className="text-[11px] font-mono bg-surface border border-border rounded-lg p-2.5 overflow-x-auto max-h-56 whitespace-pre-wrap">
                      {r.log}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
