import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../api';
import { Button, Card, ErrorText, Field, errorText } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';
import { subscribe } from '../../live/useLive';
import type { ProjectListItem } from './types';
import { ProjectTemplateModal } from './ProjectTemplateModal';

type View = 'baldosas' | 'filas';

const VIEW_KEY = 'vigiarr.proyectos.vista';

const viewPref = () => {
  try {
    return (localStorage.getItem(VIEW_KEY) as View) || 'baldosas';
  } catch {
    return 'baldosas';
  }
};

const STATUS_DOT: Record<string, string> = {
  running: 'var(--ok)',
  stopped: '#9aa0ae',
  partial: 'var(--warn)',
  unknown: '#9aa0ae',
  unlinked: '#9aa0ae',
};

const statusText = (p: ProjectListItem, t: TFunction<'projects'>) => t(`status.${p.status}`, { running: p.containers.running, total: p.containers.total });

export function ProjectsList() {
  const { t } = useTranslation('projects');
  const f = useFormat();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [view, setView] = useState<View>(() => viewPref());
  const [q, setQ] = useState('');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string>();
  const [info] = useState<string>();

  const query = useQuery({
    queryKey: ['admin', 'projects'],
    queryFn: () => api<{ missing: boolean; projects: ProjectListItem[] }>('/admin/projects'),
    staleTime: 20_000,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const u1 = subscribe('docker.containers', () => {
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
    });
    const u2 = subscribe('activity.now', () => {
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
    });
    return () => {
      u1();
      u2();
    };
  }, [qc]);

  useEffect(() => {
    if (!creating) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreating(false);
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [creating]);
  const projects = query.data?.projects ?? [];
  const missing = query.data?.missing;

  const setV = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* noop */
    }
  };

  const [createMode, setCreateMode] = useState<'empty' | 'git'>('empty');
  const [gitUrl, setGitUrl] = useState('');
  const [gitBranch, setGitBranch] = useState('main');
  const [gitToken, setGitToken] = useState('');
  const [gitPollMode, setGitPollMode] = useState<'off' | 'watch' | 'scheduled'>('off');

  const create = useMutation({
    mutationFn: (name: string) => api(`/admin/projects`, { method: 'POST', json: { name } }),
    onSuccess: (_r, name) => {
      setCreating(false);
      setNewName('');
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
      nav(`/docker/proyectos/${encodeURIComponent(name)}`);
    },
    onError: (e) => setError((e as ApiError).code),
  });

  const createFromGit = useMutation({
    mutationFn: () =>
      api<{ projectName: string }>('/admin/projects/from-git', {
        method: 'POST',
        json: {
          name: newName.trim(),
          repoUrl: gitUrl.trim(),
          branch: gitBranch.trim() || 'main',
          token: gitToken.trim() || null,
          webhookEnabled: true,
          pollMode: gitPollMode,
        },
      }),
    onSuccess: (res) => {
      setCreating(false);
      setNewName('');
      setGitUrl('');
      setGitToken('');
      setError(undefined);
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
      nav(`/docker/proyectos/${encodeURIComponent(res.projectName)}`);
    },
    onError: (e) => setError((e as ApiError).code),
  });

  const filtered = projects.filter(
    (p) =>
      (!q ||
        p.name.toLowerCase().includes(q.toLowerCase()) ||
        (p.displayName && p.displayName.toLowerCase().includes(q.toLowerCase()))) &&
      (!onlyProblems || (p.status !== 'running' && p.status !== 'unlinked')),
  );
  const counts = {
    running: projects.filter((p) => p.status === 'running').length,
    partial: projects.filter((p) => p.status === 'partial').length,
    drift: projects.filter((p) => p.drift).length,
    unlinked: projects.filter((p) => p.status === 'unlinked').length,
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2 flex-wrap" aria-label={t('list.statesAria')}>
        {counts.partial > 0 && <span className="c-chip"><span className="ms">warning</span>{t('list.counts.partial', { count: counts.partial })}</span>}
        {counts.drift > 0 && <span className="c-chip"><span className="ms">sync_problem</span>{t('list.counts.drift', { count: counts.drift })}</span>}
        {counts.unlinked > 0 && <span className="c-chip"><span className="ms">link_off</span>{t('list.counts.unlinked', { count: counts.unlinked })}</span>}
        <span className="c-chip"><span className="ms">check_circle</span>{t('list.counts.running', { count: counts.running })}</span>
      </div>
      <Card className="!p-3 sm:!p-4">
        <div className="flex gap-2 items-center flex-wrap mb-3">
          <div className="c-seg" role="radiogroup" aria-label={t('list.viewAria')}>
            {(['baldosas', 'filas'] as View[]).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} aria-label={v === 'baldosas' ? t('list.tiles') : t('list.rows')} onClick={() => setV(v)}>
                <span className="ms">{v === 'baldosas' ? 'grid_view' : 'table_rows'}</span>
                <span className="hidden sm:inline">{v === 'baldosas' ? t('list.tiles') : t('list.rows')}</span>
              </button>
            ))}
          </div>
          <label className="c-search order-first sm:order-none w-full sm:w-auto"><span className="ms">search</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('list.searchPlaceholder')} aria-label={t('list.search')} /></label>
          <label className="c-tog">
            <input type="checkbox" className="sr-only" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} aria-label={t('list.onlyProblems')} />
            <span aria-hidden className="c-sw" />{t('list.onlyProblems')}
          </label>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setShowTemplates(true)}>
            <span aria-hidden className="ms text-[17px]">apps</span>
            {t('list.fromTemplate')}
          </Button>
          <Button size="sm" onClick={() => setCreating((v) => !v)}>{t('list.new')}</Button>
          <Button size="sm" variant="ghost" onClick={() => qc.invalidateQueries({ queryKey: ['admin', 'projects'] })}>{t('list.rediscover')}</Button>
        </div>
        {missing && <p className="text-sm text-muted mb-2"><Trans i18nKey="list.missing" ns="projects" components={{ mono: <span className="font-mono" /> }} /></p>}
        {query.isError && <ErrorText>{errorText((query.error as ApiError)?.code ?? 'http_error')}</ErrorText>}
        {creating && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setCreating(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t('list.create.title')}
              onClick={(e) => e.stopPropagation()}
              className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-md flex flex-col gap-3 shadow-2xl"
              style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
            >
              <h3 className="font-semibold text-lg text-ink">{t('list.create.title')}</h3>
              <div className="c-seg self-start" role="tablist">
                <button type="button" role="tab" aria-selected={createMode === 'empty'} onClick={() => setCreateMode('empty')}>
                  {t('detail.git.emptyTab')}
                </button>
                <button type="button" role="tab" aria-selected={createMode === 'git'} onClick={() => setCreateMode('git')}>
                  {t('detail.git.fromGitTab')}
                </button>
              </div>
              {createMode === 'empty' ? (
                <>
                  <p className="text-sm text-muted">
                    <Trans i18nKey="list.create.note" ns="projects" components={{ mono: <span className="font-mono text-xs" /> }} />
                  </p>
                  <form
                    className="flex flex-col gap-3 mt-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (newName.trim()) create.mutate(newName.trim());
                    }}
                  >
                    <Field
                      label={t('list.create.name')}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder={t('list.create.placeholder')}
                      pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}"
                      autoFocus
                    />
                    <div className="flex gap-2 justify-end mt-2">
                      <Button size="sm" variant="ghost" type="button" onClick={() => setCreating(false)}>
                        {t('list.create.cancel')}
                      </Button>
                      <Button size="sm" type="submit" disabled={!newName.trim() || create.isPending}>
                        {t('list.create.submit')}
                      </Button>
                    </div>
                  </form>
                </>
              ) : (
                <form
                  className="flex flex-col gap-3 mt-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newName.trim() && gitUrl.trim()) createFromGit.mutate();
                  }}
                >
                  <Field
                    label={t('list.create.name')}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t('list.create.placeholder')}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}"
                    autoFocus
                  />
                  <Field
                    label={t('detail.git.repoUrl')}
                    value={gitUrl}
                    onChange={(e) => setGitUrl(e.target.value)}
                    placeholder="https://git.example.com/user/app.git"
                    required
                  />
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field
                      label={t('detail.git.branch')}
                      value={gitBranch}
                      onChange={(e) => setGitBranch(e.target.value)}
                      placeholder="main"
                    />
                    <label className="text-sm flex flex-col gap-1">
                      <span className="text-muted text-xs">{t('detail.git.polling.title')}</span>
                      <select
                        className="h-9 rounded-xl bg-surface-2 border border-border px-2 text-sm text-ink"
                        value={gitPollMode}
                        onChange={(e) => setGitPollMode(e.target.value as 'off' | 'watch' | 'scheduled')}
                      >
                        <option value="off">{t('detail.git.polling.off.label')}</option>
                        <option value="watch">{t('detail.git.polling.watch.label')}</option>
                        <option value="scheduled">{t('detail.git.polling.scheduled.label')}</option>
                      </select>
                    </label>
                  </div>
                  <Field
                    label={t('detail.git.token')}
                    type="password"
                    value={gitToken}
                    onChange={(e) => setGitToken(e.target.value)}
                    placeholder={t('detail.git.tokenPlaceholder')}
                  />
                  <div className="flex gap-2 justify-end mt-2">
                    <Button size="sm" variant="ghost" type="button" onClick={() => setCreating(false)}>
                      {t('list.create.cancel')}
                    </Button>
                    <Button size="sm" type="submit" disabled={!newName.trim() || !gitUrl.trim() || createFromGit.isPending}>
                      {t('detail.git.fromGitSubmit')}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
        <ErrorText>{errorText(error)}</ErrorText>
        {info && <p className="text-sm text-ok mb-2">{info}</p>}
        {query.isLoading ? (
          <p className="text-muted text-sm">{t('list.loading')}</p>
        ) : view === 'baldosas' ? (
          <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(220px,1fr))' }}>
            {filtered.map((p) => (
              <Link
                key={p.name}
                role="article"
                to={`/docker/proyectos/${encodeURIComponent(p.name)}`}
                aria-label={p.name}
                className="item rounded-[20px] p-3.5 flex flex-col gap-1.5 min-w-0 border border-border hover:border-[var(--accent)] transition-colors text-ink"
              >
                <div className="flex items-start justify-between mb-0.5 gap-2">
                  <span className="ms text-selected-bg text-[26px]">folder_code</span>
                  {p.deploy && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-surface-2 border border-border text-muted shrink-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          background: p.deploy.lastStatus === 'passed' ? 'var(--ok)' : p.deploy.lastStatus === 'failed' ? 'var(--error)' : 'var(--accent)',
                        }}
                      />
                      CI/CD
                    </span>
                  )}
                </div>
                <span className="font-bold truncate text-[15px]">{p.displayName || p.name}</span>
                {p.displayName && p.displayName !== p.name && (
                  <span className="text-[11px] text-muted font-mono truncate -mt-1">{p.name}</span>
                )}
                <div className="c-sub !text-[11px] truncate">
                  <i style={{ background: STATUS_DOT[p.status], width: 7, height: 7, borderRadius: 4, display: 'inline-block', marginRight: 5 }} />
                  {statusText(p, t)}{p.drift ? ` · ${t('list.drift')}` : ''}{(p.unverified ?? 0) > 0 ? ` · ${t('list.unverified', { count: p.unverified ?? 0 })}` : ''}
                </div>
              </Link>
            ))}
            {!filtered.length && <p className="text-muted text-sm">{t('list.empty')}</p>}
          </div>
        ) : (
          <div>
            <div className="hidden md:grid grid-cols-[40px_minmax(160px,1.5fr)_minmax(140px,1fr)_100px_130px] gap-2.5 text-[10.5px] uppercase tracking-wider text-muted px-3 pb-1.5">
              <span /><span>{t('list.cols.project')}</span><span>Compose</span><span>{t('list.cols.containers')}</span><span>{t('list.cols.created')}</span>
            </div>
            {filtered.map((p) => (
              <Link
                key={p.name}
                to={`/docker/proyectos/${encodeURIComponent(p.name)}`}
                aria-label={p.name}
                className="grid grid-cols-[36px_minmax(0,1fr)_auto] md:grid-cols-[40px_minmax(160px,1.5fr)_minmax(140px,1fr)_100px_130px] gap-2.5 items-center bg-surface border border-border rounded-2xl px-3 py-2.5 mb-1.5 hover:border-[var(--accent)] transition-colors text-ink"
              >
                <span className="ms text-selected-bg">folder_code</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-bold truncate block">{p.displayName || p.name}</span>
                    {p.deploy && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-surface-2 border border-border text-muted shrink-0">
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{
                            background: p.deploy.lastStatus === 'passed' ? 'var(--ok)' : p.deploy.lastStatus === 'failed' ? 'var(--error)' : 'var(--accent)',
                          }}
                        />
                        CI/CD
                      </span>
                    )}
                  </div>
                  {p.displayName && p.displayName !== p.name && (
                    <span className="text-[11px] text-muted font-mono truncate block">{p.name}</span>
                  )}
                  <div className="text-muted text-xs truncate">
                    <i style={{ background: STATUS_DOT[p.status], width: 7, height: 7, borderRadius: 4, display: 'inline-block', marginRight: 5 }} />
                    {statusText(p, t)}{p.drift ? ` · ${t('list.drift')}` : ''}{(p.unverified ?? 0) > 0 ? ` · ${t('list.unverified', { count: p.unverified ?? 0 })}` : ''}
                    {p.composeFile && <span className="md:hidden"> · {p.composeFile}</span>}
                  </div>
                </div>
                <span className="hidden md:block text-xs text-muted truncate">{p.composeFile ?? (p.ambiguousCompose.length ? t('list.composeAmbiguous') : t('list.noCompose'))}</span>
                <span className="text-xs text-muted tabular-nums">{p.containers.total ? `${p.containers.running}/${p.containers.total}` : '—'}</span>
                <span className="hidden md:block text-xs text-muted">{p.createdAt ? f.dateTime(p.createdAt) : '—'}</span>
              </Link>
            ))}
            {!filtered.length && <p className="text-muted text-sm">{t('list.empty')}</p>}
          </div>
        )}
      </Card>
      {showTemplates && <ProjectTemplateModal onClose={() => setShowTemplates(false)} />}
    </div>
  );
}
