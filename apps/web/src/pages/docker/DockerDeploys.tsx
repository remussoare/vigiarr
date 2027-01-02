import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type ApiError } from '../../api';
import { Button, Card, ErrorText, useConfirm } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';
import { useActivityFeed, type ActivityItem } from '../../activity/useActivity';
import {
  ProjectGitDeployModal,
  type ProjectDeployConfig,
  type ProjectDeployRun,
  type QueuedDeployItem,
} from '../projects/ProjectGitDeployModal';
import type { ProjectListItem } from '../projects/types';

interface DeploysOverview {
  deploys: ProjectDeployConfig[];
  runs: Array<ProjectDeployRun & { projectId?: string; projectName?: string }>;
  queued?: QueuedDeployItem[];
  defaults: { watchMinutes: number; autoHours: number };
}

/** Dedicated CI/CD & Auto-Deploy dashboard under Docker › Despliegues (/docker/despliegues). */
export function DockerDeploys() {
  const { t } = useTranslation('projects');
  const fmt = useFormat();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { ask, dlg } = useConfirm();
  const activity = useActivityFeed();

  const hasActiveDeployActivity = activity.running.some(
    (a) => (a.kind === 'project_deploy' || a.kind === 'rollback') && a.target?.startsWith('project:'),
  );

  const [recentlyTriggered, setRecentlyTriggered] = useState<string[]>([]);

  const q = useQuery({
    queryKey: ['admin', 'projects-deploys'],
    queryFn: () => api<DeploysOverview>('/admin/projects/deploys'),
    staleTime: 10_000,
    refetchInterval: (query) =>
      query.state.data?.deploys?.some((d) => d.lastStatus === 'running') ||
      (query.state.data?.queued?.length ?? 0) > 0 ||
      recentlyTriggered.length > 0 ||
      hasActiveDeployActivity
        ? 2_000
        : 15_000,
  });

  const projectsQ = useQuery({
    queryKey: ['admin', 'projects'],
    queryFn: () => api<{ projects: ProjectListItem[] }>('/admin/projects'),
    staleTime: 30_000,
  });

  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [showLinkPicker, setShowLinkPicker] = useState(false);
  const [showNewGit, setShowNewGit] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
  const [diagTarget, setDiagTarget] = useState<string | null>(null);
  const [diagResults, setDiagResults] = useState<Record<string, { cause: string; fix: string; model?: string; error?: string }>>({});
  const [runningProject, setRunningProject] = useState<string | null>(null);

  const diagnoseDeploy = useMutation({
    mutationFn: async ({ key, projectName, logTail }: { key: string; projectName: string; logTail?: string }) => {
      setDiagTarget(key);
      try {
        const res = await api<{ cause: string; fix: string; model?: string }>('/admin/docker/diagnose', {
          method: 'POST',
          json: { kind: 'deploy', target: projectName, ...(logTail ? { logTail } : {}) },
        });
        return { key, res };
      } finally {
        setDiagTarget((cur) => (cur === key ? null : cur));
      }
    },
    onSuccess: ({ key, res }) => {
      setDiagResults((prev) => ({ ...prev, [key]: res }));
    },
    onError: (e, vars) => {
      const code = (e as ApiError).code;
      const msg = code === 'ai_not_configured' ? t('deploys.diagnosisNoAi') : (e as ApiError).detail || t('deploys.diagnosisError');
      setDiagResults((prev) => ({ ...prev, [vars.key]: { cause: '', fix: '', error: msg } }));
    },
  });
  const [rollingBackKey, setRollingBackKey] = useState<string | null>(null);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [runOk, setRunOk] = useState<string | null>(null);

  const [gitName, setGitName] = useState('');
  const [gitUrl, setGitUrl] = useState('');
  const [gitBranch, setGitBranch] = useState('main');
  const [gitUser, setGitUser] = useState('');
  const [gitToken, setGitToken] = useState('');
  const [gitPollMode, setGitPollMode] = useState<'off' | 'watch' | 'scheduled'>('off');
  const [showGitEnv, setShowGitEnv] = useState(false);
  const [gitEnv, setGitEnv] = useState('');
  const [gitErr, setGitErr] = useState<string | null>(null);

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['admin', 'projects-deploys'] }),
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] }),
    ]);

  const runNow = useMutation({
    mutationFn: async (projectName: string) => {
      setRunningProject(projectName);
      setRunErr(null);
      setRunOk(null);
      try {
        return await api<{ status?: string; started?: boolean; error?: string }>(
          `/admin/projects/${encodeURIComponent(projectName)}/git-deploy/run`,
          { method: 'POST', json: { async: true } },
        );
      } finally {
        setRunningProject((cur) => (cur === projectName ? null : cur));
      }
    },
    onSuccess: (res, projectName) => {
      if (res?.status === 'queued') {
        setRecentlyTriggered((prev) => (prev.includes(projectName) ? prev : [...prev, projectName]));
      }
      void invalidate();
    },
    onError: (e) => {
      setRunErr((e as ApiError).detail || (e as ApiError).message || t('detail.git.failed'));
      void invalidate();
    },
  });

  const cancelQueued = useMutation({
    mutationFn: (projectName: string) =>
      api<{ ok: boolean; cancelled: boolean }>(`/admin/projects/${encodeURIComponent(projectName)}/git-deploy/queue`, {
        method: 'DELETE',
      }),
    onSuccess: () => void invalidate(),
  });

  const rollbackRun = useMutation({
    mutationFn: async ({ projectName, commitSha }: { projectName: string; commitSha: string }) => {
      const key = `${projectName}:${commitSha}`;
      setRollingBackKey(key);
      setRunErr(null);
      setRunOk(null);
      try {
        return await api<{ status: string; commitSha: string; error?: string }>(
          `/admin/projects/${encodeURIComponent(projectName)}/git-deploy/rollback`,
          { method: 'POST', json: { commitSha } },
        );
      } finally {
        setRollingBackKey((cur) => (cur === key ? null : cur));
      }
    },
    onSuccess: (res) => {
      if (res.status === 'passed') {
        setRunOk(t('detail.git.rolledBack', { sha: res.commitSha.slice(0, 7) }));
      } else {
        setRunErr(res.error || t('detail.git.failed'));
      }
      void invalidate();
    },
    onError: (e) => {
      setRunErr((e as ApiError).detail || (e as ApiError).message || t('detail.git.failed'));
      void invalidate();
    },
  });

  const createFromGit = useMutation({
    mutationFn: () =>
      api<{ projectName: string; deployStatus?: string; error?: string }>('/admin/projects/from-git', {
        method: 'POST',
        json: {
          name: gitName.trim(),
          repoUrl: gitUrl.trim(),
          branch: gitBranch.trim() || 'main',
          registryUser: gitUser.trim() || undefined,
          token: gitToken.trim() || undefined,
          webhookEnabled: true,
          pollMode: gitPollMode,
          ...(gitEnv.trim() ? { envContent: gitEnv } : {}),
        },
      }),
    onSuccess: (res) => {
      void invalidate();
      if (res?.deployStatus === 'failed') {
        setGitErr(res.error || t('deploys.createError'));
        return;
      }
      setShowNewGit(false);
      setGitName('');
      setGitUrl('');
      setGitBranch('main');
      setGitUser('');
      setGitToken('');
      setGitPollMode('off');
      setShowGitEnv(false);
      setGitEnv('');
      setGitErr(null);
      if (res?.projectName) nav(`/docker/proyectos/${encodeURIComponent(res.projectName)}`);
    },
    onError: (e) => setGitErr((e as ApiError).detail || (e as ApiError).message || t('deploys.createError')),
  });

  const deploys = q.data?.deploys ?? [];
  const runs = q.data?.runs ?? [];
  const queuedList = q.data?.queued ?? [];
  const watchMin = q.data?.defaults?.watchMinutes ?? 2;
  const autoHrs = q.data?.defaults?.autoHours ?? 6;
  const projectsList = projectsQ.data?.projects ?? [];
  const displayNameByFolder = new Map(projectsList.map((p) => [p.name, p.displayName || p.name]));
  const nameById = new Map(deploys.map((d) => [d.projectId, displayNameByFolder.get(d.projectName) || d.projectName]));
  const deployById = new Map(deploys.map((d) => [d.projectId, d]));
  const deployByName = new Map(deploys.map((d) => [d.projectName, d]));
  const queuedByProject = new Map(queuedList.map((item) => [item.projectName, item]));
  const configuredNames = new Set(deploys.map((d) => d.projectName));
  const unconfiguredProjects = projectsList.filter((p) => !configuredNames.has(p.name));
  const activeActivityByProject = new Map<string, ActivityItem>();
  const activeStepByProject = new Map<string, string>();
  for (const act of activity.running) {
    if ((act.kind === 'project_deploy' || act.kind === 'rollback') && act.target?.startsWith('project:')) {
      const pName = act.target.slice('project:'.length);
      activeActivityByProject.set(pName, act);
      const lastStep = act.steps?.[act.steps.length - 1]?.label;
      activeStepByProject.set(pName, lastStep || act.title);
    }
  }

  // Clear optimistic "starting" placeholder once server confirms running/queued or after 6s
  useEffect(() => {
    if (recentlyTriggered.length === 0) return;
    const confirmed = new Set<string>([
      ...activeActivityByProject.keys(),
      ...deploys.filter((d) => d.lastStatus === 'running').map((d) => d.projectName),
      ...queuedList.map((item) => item.projectName),
    ]);
    const stillWaiting = recentlyTriggered.filter((n) => !confirmed.has(n));
    if (stillWaiting.length !== recentlyTriggered.length) {
      setRecentlyTriggered(stillWaiting);
      return;
    }
    const timer = setTimeout(() => setRecentlyTriggered([]), 6000);
    return () => clearTimeout(timer);
  }, [recentlyTriggered, deploys, queuedList, activity.running]);

  const runningProjectNames = new Set<string>([
    ...activeActivityByProject.keys(),
    ...deploys.filter((d) => d.lastStatus === 'running').map((d) => d.projectName),
    ...recentlyTriggered.filter((n) => !queuedByProject.has(n)),
  ]);
  const liveQueueCount = runningProjectNames.size + queuedList.length;

  const onCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!gitName.trim() || !gitUrl.trim()) return;
    setGitErr(null);
    createFromGit.mutate();
  };

  const statusDot = (st: string | null) =>
    st === 'passed' ? 'var(--ok, #10b981)' : st === 'failed' ? '#ef4444' : st === 'running' ? '#38bdf8' : '#9aa0ae';

  return (
    <div className="flex flex-col gap-4 w-full min-w-0">
      {dlg}
      {/* Header + Primary Actions */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-base font-bold text-ink m-0">{t('deploys.title')}</h2>
          <p className="c-sub text-xs mt-0.5">{t('deploys.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {unconfiguredProjects.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={showLinkPicker ? 'primary' : 'ghost'}
              onClick={() => {
                setShowLinkPicker((v) => !v);
                setShowNewGit(false);
              }}
            >
              <span aria-hidden className="ms text-[17px]">{showLinkPicker ? 'close' : 'add_link'}</span>
              {showLinkPicker ? t('deploys.cancel') : t('deploys.addExisting')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setShowNewGit((v) => !v);
              setShowLinkPicker(false);
              setGitErr(null);
            }}
          >
            <span aria-hidden className="ms text-[17px]">{showNewGit ? 'close' : 'rocket_launch'}</span>
            {showNewGit ? t('deploys.cancel') : t('deploys.newFromGit')}
          </Button>
          <Link
            to="/ajustes/servidor"
            title={t('deploys.defaultsLink')}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-border bg-surface text-xs font-medium text-muted hover:text-ink transition-colors no-underline"
          >
            <span aria-hidden className="ms text-[16px]">tune</span>
            <span className="hidden sm:inline">{t('deploys.defaultsLink')}</span>
          </Link>
        </div>
      </div>

      {/* Picker to configure CI/CD on an existing project */}
      {showLinkPicker && unconfiguredProjects.length > 0 && (
        <Card className="!p-4 flex flex-col gap-2.5">
          <div>
            <b className="text-sm">{t('deploys.pickProjectTitle')}</b>
            <p className="c-sub text-xs mt-0.5">{t('deploys.pickProjectHint')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {unconfiguredProjects.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => {
                  setShowLinkPicker(false);
                  setEditingProject(p.name);
                }}
                className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-surface-2 border border-border hover:border-[var(--accent)] text-xs font-semibold text-ink transition-colors cursor-pointer"
              >
                <span aria-hidden className="ms text-[17px] text-[var(--selected-bg)]">folder_code</span>
                <span>{p.displayName || p.name}</span>
                <span aria-hidden className="ms text-[15px] text-muted">add</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {/* Inline New from Git form */}
      {showNewGit && (
        <Card className="!p-4">
          <form onSubmit={onCreateSubmit} className="flex flex-col gap-3">
            <div>
              <b className="text-sm">{t('deploys.newFromGit')}</b>
              <p className="c-sub text-xs mt-0.5">{t('deploys.newFromGitHint')}</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('deploys.namePlaceholder')}</span>
                <input
                  type="text"
                  required
                  value={gitName}
                  onChange={(e) => setGitName(e.target.value)}
                  placeholder={t('list.create.placeholder')}
                  className="h-9 rounded-xl bg-surface-2 border border-border px-3 text-xs text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('deploys.gitUrl')}</span>
                <input
                  type="url"
                  required
                  value={gitUrl}
                  onChange={(e) => setGitUrl(e.target.value)}
                  placeholder="https://git.example.com/user/repo.git"
                  className="h-9 rounded-xl bg-surface-2 border border-border px-3 text-xs font-mono text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('detail.git.branch')}</span>
                <input
                  type="text"
                  value={gitBranch}
                  onChange={(e) => setGitBranch(e.target.value)}
                  placeholder="main"
                  className="h-9 rounded-xl bg-surface-2 border border-border px-3 text-xs font-mono text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('detail.git.user')}</span>
                <input
                  type="text"
                  value={gitUser}
                  onChange={(e) => setGitUser(e.target.value)}
                  placeholder={t('detail.git.userPlaceholder')}
                  className="h-9 rounded-xl bg-surface-2 border border-border px-3 text-xs text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('detail.git.token')}</span>
                <input
                  type="password"
                  value={gitToken}
                  onChange={(e) => setGitToken(e.target.value)}
                  placeholder={t('deploys.tokenPlaceholder')}
                  className="h-9 rounded-xl bg-surface-2 border border-border px-3 text-xs text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                <span>{t('detail.git.polling.title')}</span>
                <select
                  value={gitPollMode}
                  onChange={(e) => setGitPollMode(e.target.value as 'off' | 'watch' | 'scheduled')}
                  className="h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-xs text-ink"
                >
                  <option value="off">{t('detail.git.polling.off.label')}</option>
                  <option value="watch">{t('detail.git.polling.watch.label')} ({watchMin}m)</option>
                  <option value="scheduled">{t('detail.git.polling.scheduled.label')} ({autoHrs}h)</option>
                </select>
              </label>
            </div>
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                aria-expanded={showGitEnv}
                onClick={() => setShowGitEnv((v) => !v)}
                className="self-start inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink cursor-pointer"
              >
                <span aria-hidden className="ms text-[16px]">{showGitEnv ? 'expand_less' : 'expand_more'}</span>
                <span>{t('deploys.envToggle')}</span>
              </button>
              {showGitEnv && (
                <div className="flex flex-col gap-1">
                  <textarea
                    rows={4}
                    value={gitEnv}
                    onChange={(e) => setGitEnv(e.target.value)}
                    placeholder={t('deploys.envPlaceholder')}
                    aria-label={t('deploys.envToggle')}
                    className="w-full rounded-xl bg-surface-2 border border-border px-3 py-2 text-xs font-mono text-ink resize-y"
                  />
                  <span className="c-sub !text-[11px]">{t('deploys.envHint')}</span>
                </div>
              )}
            </div>
            {gitErr && <ErrorText>{gitErr}</ErrorText>}
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setShowNewGit(false)}>
                {t('deploys.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={createFromGit.isPending}>
                {createFromGit.isPending ? t('deploys.creating') : t('deploys.createAndDeploy')}
              </Button>
            </div>
          </form>
        </Card>
      )}
      {runErr && <ErrorText>{runErr}</ErrorText>}
      {runOk && <p className="text-xs text-ok font-medium m-0">{runOk}</p>}

      {/* Live Running & Queued Deploys Panel */}
      {liveQueueCount > 0 && (
        <Card className="!p-4 flex flex-col gap-2.5 border-sky-500/35 bg-sky-500/[0.03]">
          <div className="flex items-center gap-2">
            <span aria-hidden className="ms text-[18px] text-sky-400 animate-spin">progress_activity</span>
            <b className="text-[14.5px]">{t('deploys.queueTitle', { count: liveQueueCount })}</b>
          </div>
          <div className="flex flex-col gap-2">
            {[...runningProjectNames].map((pName) => {
              const cfg = deployByName.get(pName);
              const act = activeActivityByProject.get(pName);
              const steps = act?.steps ?? [];
              const displayName = displayNameByFolder.get(pName) || pName;
              const trigger = typeof act?.details?.trigger === 'string' ? act.details.trigger : null;
              return (
                <div
                  key={`run-${pName}`}
                  className="rounded-xl border border-sky-500/30 bg-surface px-3.5 py-2.5 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0" />
                      <Link
                        to={`/docker/proyectos/${encodeURIComponent(pName)}`}
                        className="text-[13px] font-bold text-ink hover:text-[var(--accent)] no-underline truncate"
                      >
                        {displayName}
                      </Link>
                      {cfg?.branch && (
                        <span className="px-1.5 py-0.5 rounded bg-surface-2 border border-border text-[10.5px] font-mono text-muted">
                          {cfg.branch}
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-400 text-[10.5px] font-semibold">
                        {t('deploys.queueRunning')}
                      </span>
                      {trigger && (
                        <span className="px-1.5 py-0.5 rounded bg-surface-2 border border-border font-mono text-[10.5px] text-muted">
                          {t(`detail.git.triggers.${trigger}`, { defaultValue: trigger })}
                        </span>
                      )}
                    </div>
                    {act?.startedAt && (
                      <span className="text-[11px] text-muted tabular-nums shrink-0">{fmt.dateTime(act.startedAt)}</span>
                    )}
                  </div>
                  {steps.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] pl-4">
                      {steps.map((st, idx) => {
                        const isLast = idx === steps.length - 1;
                        return (
                          <span
                            key={`${st.at}-${idx}`}
                            className={`inline-flex items-center gap-1 ${isLast ? 'text-sky-400 font-medium' : 'text-muted'}`}
                          >
                            <span aria-hidden className={`ms text-[14px] ${isLast ? 'animate-spin' : 'text-emerald-400'}`}>
                              {isLast ? 'progress_activity' : 'check_circle'}
                            </span>
                            <span>{st.label}</span>
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-sky-400 pl-4">
                      {activeStepByProject.get(pName) ?? t('deploys.starting')}
                    </div>
                  )}
                </div>
              );
            })}

            {queuedList.map((item) => {
              const displayName = displayNameByFolder.get(item.projectName) || item.projectName;
              return (
                <div
                  key={`q-${item.projectId}`}
                  className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] px-3.5 py-2.5 flex items-center justify-between gap-2.5 flex-wrap"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span aria-hidden className="ms text-[17px] text-amber-400 shrink-0">schedule</span>
                    <b className="text-[13px] text-ink truncate">{displayName}</b>
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 text-[10.5px] font-semibold">
                      {t('deploys.queueWaiting')}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-surface border border-border font-mono text-[10.5px] text-muted">
                      {t(`detail.git.triggers.${item.trigger}`, { defaultValue: item.trigger })}
                    </span>
                    {item.commitSha && (
                      <span className="font-mono text-[11px] text-muted">{item.commitSha.slice(0, 7)}</span>
                    )}
                    <span className="text-[11.5px] text-muted">{t('deploys.queueWaitingHint')}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] text-muted tabular-nums">{fmt.dateTime(item.queuedAt)}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={cancelQueued.isPending}
                      onClick={() => cancelQueued.mutate(item.projectName)}
                    >
                      <span aria-hidden className="ms text-[15px]">close</span>
                      {t('deploys.cancelQueue')}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Active Auto-Deploys */}
      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <b className="text-[14.5px]">{t('deploys.activeTitle', { count: deploys.length })}</b>
        </div>
        {deploys.length === 0 ? (
          <p className="c-sub text-xs">{t('deploys.empty')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {deploys.map((d) => (
              <div
                key={d.projectId}
                className="rounded-xl border border-border bg-surface-2/60 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${d.lastStatus === 'running' ? 'animate-pulse' : ''}`}
                    style={{ background: statusDot(d.lastStatus) }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        to={`/docker/proyectos/${encodeURIComponent(d.projectName)}`}
                        className="text-[13.5px] font-bold text-ink hover:text-[var(--accent)] no-underline truncate"
                      >
                        {displayNameByFolder.get(d.projectName) || d.projectName}
                      </Link>
                      <span className="px-2 py-0.5 rounded-md bg-surface border border-border text-[10.5px] font-mono text-muted">
                        {d.branch}
                      </span>
                      {d.webhookEnabled && (
                        <span className="px-2 py-0.5 rounded-md bg-sky-500/10 border border-sky-500/25 text-sky-500 text-[10.5px] font-semibold">
                          {t('detail.git.triggers.webhook')}
                        </span>
                      )}
                      {d.pollMode !== 'off' && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-emerald-500 text-[10.5px] font-semibold">
                          {d.pollMode === 'watch'
                            ? `${t('detail.git.triggers.watch')} · ${d.pollMinutes ?? watchMin}m`
                            : `${t('detail.git.triggers.scheduled')} · ${d.pollHours ?? autoHrs}h`}
                        </span>
                      )}
                      {queuedByProject.has(d.projectName) && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400 text-[10.5px] font-semibold">
                          {t('detail.git.queuedBadge')}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-muted truncate mt-0.5">
                      {d.repoUrl}
                      {d.lastCommit ? ` · ${d.lastCommit.slice(0, 7)}` : ''}
                      {d.lastDeployedAt ? ` · ${fmt.dateTime(d.lastDeployedAt)}` : ''}
                    </div>
                    {(activeStepByProject.get(d.projectName) || d.lastStatus === 'running') && (
                      <div className="text-[11px] text-sky-400 flex items-center gap-1.5 mt-1 truncate">
                        <span aria-hidden className="ms text-[14px] animate-spin">progress_activity</span>
                        <span className="truncate">
                          {activeStepByProject.get(d.projectName) ?? t('detail.git.status.running')}
                        </span>
                      </div>
                    )}
                    {d.lastStatus === 'failed' && d.lastError && (
                      <div className="text-[11px] text-red-400 truncate mt-0.5">{d.lastError}</div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={runningProject === d.projectName || d.lastStatus === 'running'}
                    onClick={() => runNow.mutate(d.projectName)}
                  >
                    <span
                      aria-hidden
                      className={`ms text-[16px] ${runningProject === d.projectName || d.lastStatus === 'running' ? 'animate-spin' : ''}`}
                    >
                      {runningProject === d.projectName || d.lastStatus === 'running' ? 'progress_activity' : 'play_arrow'}
                    </span>
                    {t('deploys.runNow')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingProject(d.projectName)}
                  >
                    <span aria-hidden className="ms text-[16px]">tune</span>
                    {t('deploys.configure')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Global Run History */}
      <Card className="!p-4 flex flex-col gap-3">
        <b className="text-[14.5px]">{t('deploys.historyTitle')}</b>
        {runs.length === 0 ? (
          <p className="c-sub text-xs">{t('deploys.historyEmpty')}</p>
        ) : (
          <div className="flex flex-col divide-y divide-border">
            {runs.slice(0, 20).map((r) => {
              const cfg = (r.projectId ? deployById.get(r.projectId) : undefined) ?? (r.projectName ? deployByName.get(r.projectName) : undefined);
              const projName = (r.projectId && nameById.get(r.projectId)) || r.projectName || r.projectId || '—';
              const targetFolder = cfg?.projectName || r.projectName;
              const canRollback =
                !!cfg &&
                cfg.strategy === 'git_compose' &&
                r.status === 'passed' &&
                !!r.commitSha &&
                r.commitSha !== cfg.lastCommit &&
                cfg.lastStatus !== 'running';
              const rbKey = targetFolder && r.commitSha ? `${targetFolder}:${r.commitSha}` : '';
              const isOpen = expandedRunId === r.id;
              return (
                <div key={r.id} className="py-2 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-3 text-xs flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: statusDot(r.status) }} />
                      <b className="text-ink truncate">{projName}</b>
                      <span className="px-1.5 py-0.5 rounded bg-surface-2 border border-border font-mono text-[10.5px] text-muted">
                        {t(`detail.git.triggers.${r.trigger}`, { defaultValue: r.trigger })}
                      </span>
                      {r.commitSha && (
                        <span className="font-mono text-[11px] text-muted">{r.commitSha.slice(0, 7)}</span>
                      )}
                      {r.commitMessage && (
                        <span className="text-muted truncate max-w-[260px] hidden sm:inline">{r.commitMessage}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-muted tabular-nums">
                      {r.status === 'failed' && r.error && (
                        <span className="text-red-400 truncate max-w-[180px]">{r.error}</span>
                      )}
                      <span>{fmt.dateTime(r.startedAt)}</span>
                      {canRollback && targetFolder && r.commitSha && (
                        <button
                          type="button"
                          disabled={rollingBackKey === rbKey}
                          onClick={() =>
                            ask({
                              title: t('detail.git.rollbackTitle', { sha: r.commitSha!.slice(0, 7) }),
                              message: t('detail.git.rollbackConfirm', { sha: r.commitSha!.slice(0, 7) }),
                              confirmLabel: t('detail.git.rollback'),
                              run: () => rollbackRun.mutate({ projectName: targetFolder, commitSha: r.commitSha! }),
                            })
                          }
                          className="text-[11px] text-amber-500 hover:underline font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {t('detail.git.rollback')}
                        </button>
                      )}
                      {r.status === 'failed' && targetFolder && (
                        <button
                          type="button"
                          disabled={diagTarget === `run:${r.id}`}
                          onClick={() =>
                            diagnoseDeploy.mutate({
                              key: `run:${r.id}`,
                              projectName: targetFolder,
                              logTail: [r.error ?? '', r.log ?? ''].filter(Boolean).join('\n'),
                            })
                          }
                          className="text-[11px] text-[var(--accent)] hover:underline font-semibold cursor-pointer inline-flex items-center gap-0.5 disabled:opacity-50"
                        >
                          <span aria-hidden className={`ms text-[14px] ${diagTarget === `run:${r.id}` ? 'animate-spin' : ''}`}>
                            {diagTarget === `run:${r.id}` ? 'progress_activity' : 'auto_awesome'}
                          </span>
                          {diagTarget === `run:${r.id}` ? t('deploys.diagnosing') : t('deploys.diagnose')}
                        </button>
                      )}
                      {(r.log || r.error) && (
                        <button
                          type="button"
                          onClick={() => setExpandedRunId(isOpen ? null : r.id)}
                          className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {isOpen ? t('detail.git.hideLog') : t('detail.git.viewLog')}
                        </button>
                      )}
                    </div>
                  </div>
                  {diagResults[`run:${r.id}`] && (
                    <div className="rounded-xl border border-border bg-surface-2 p-2.5 text-xs flex flex-col gap-1.5">
                      {diagResults[`run:${r.id}`].error ? (
                        <span className="text-red-400">{diagResults[`run:${r.id}`].error}</span>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5 font-bold text-ink">
                            <span aria-hidden className="ms text-[15px] text-[var(--accent)]">auto_awesome</span>
                            <span>{t('deploys.diagnosisTitle')}</span>
                            {diagResults[`run:${r.id}`].model && <span className="c-sub font-mono ml-auto">{diagResults[`run:${r.id}`].model}</span>}
                          </div>
                          <div><b className="text-muted">{t('deploys.diagnosisCause')}: </b><span className="text-ink">{diagResults[`run:${r.id}`].cause}</span></div>
                          {diagResults[`run:${r.id}`].fix && (
                            <div><b className="text-muted">{t('deploys.diagnosisFix')}: </b><span className="text-ink">{diagResults[`run:${r.id}`].fix}</span></div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {isOpen && (r.log || r.error) && (
                    <pre className="text-[11px] font-mono bg-surface-2 border border-border rounded-xl p-2.5 max-h-60 overflow-auto whitespace-pre-wrap text-ink/90">
                      {r.log || r.error}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {editingProject && (
        <ProjectGitDeployModal
          projectName={editingProject}
          onClose={() => {
            setEditingProject(null);
            void invalidate();
          }}
        />
      )}
    </div>
  );
}
