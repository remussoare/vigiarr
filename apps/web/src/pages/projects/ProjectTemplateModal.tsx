import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type ApiError } from '../../api';
import { Button, ErrorText, Field, errorText } from '../../ui/kit';

interface PortOwner {
  name: string;
  project?: string;
  state: string;
  publicPort: number;
  privatePort: number;
  proto: string;
}

interface TemplatePortSpec {
  key: string;
  label: string;
  defaultPort: number;
  proto: 'tcp' | 'udp';
  inUse: boolean;
  owners: PortOwner[];
}

interface TemplateEnvSpec {
  key: string;
  label: string;
  defaultValue?: string;
  secret?: boolean;
  generateHexBytes?: number;
}

type TemplateCategory = 'media' | 'network' | 'security' | 'ai' | 'home';

interface StackTemplateView {
  id: string;
  name: string;
  category: TemplateCategory;
  icon: string;
  descriptionEs: string;
  descriptionEn: string;
  defaultPorts: TemplatePortSpec[];
  envVars: TemplateEnvSpec[];
}

const ICONS_CDN = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';

const CATEGORIES: Array<'all' | TemplateCategory> = ['all', 'media', 'network', 'security', 'ai', 'home'];

export function ProjectTemplateModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation('projects');
  const qc = useQueryClient();
  const nav = useNavigate();
  const isEs = (i18n.resolvedLanguage ?? i18n.language ?? 'es').startsWith('es');

  const q = useQuery({
    queryKey: ['admin', 'project-templates'],
    queryFn: () => api<{ templates: StackTemplateView[] }>('/admin/projects/templates'),
    staleTime: 15_000,
  });

  const [category, setCategory] = useState<'all' | TemplateCategory>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<StackTemplateView | null>(null);
  const [projectName, setProjectName] = useState('');
  const [ports, setPorts] = useState<Record<string, string>>({});
  const [envVals, setEnvVals] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickTemplate = (tpl: StackTemplateView) => {
    setSelected(tpl);
    setProjectName(tpl.id);
    const initialPorts: Record<string, string> = {};
    for (const p of tpl.defaultPorts) {
      initialPorts[p.key] = String(p.defaultPort);
    }
    const initialEnv: Record<string, string> = {};
    for (const v of tpl.envVars) {
      initialEnv[v.key] = v.defaultValue ?? '';
    }
    setPorts(initialPorts);
    setEnvVals(initialEnv);
    setErr(null);
  };

  const deployMut = useMutation({
    mutationFn: () => {
      const parsedPorts: Record<string, number> = {};
      for (const p of selected!.defaultPorts) {
        const num = Number(ports[p.key]);
        if (Number.isInteger(num) && num >= 1 && num <= 65535) {
          parsedPorts[p.key] = num;
        }
      }
      const envPayload: Record<string, string> = {};
      for (const v of selected!.envVars) {
        const val = (envVals[v.key] ?? '').trim();
        if (val) envPayload[v.key] = val;
      }
      return api<{ ok: boolean; name: string }>('/admin/projects/from-template', {
        method: 'POST',
        json: {
          templateId: selected!.id,
          name: projectName.trim(),
          ports: parsedPorts,
          env: envPayload,
          deploy: true,
        },
      });
    },
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
      onClose();
      nav(`/docker/proyectos/${encodeURIComponent(res.name)}`);
    },
    onError: (e) => {
      const ae = e as ApiError;
      if (ae.code === 'port_conflict') {
        setErr(t('templates.portConflictError'));
      } else if (ae.code === 'name_taken') {
        setErr(t('templates.nameTaken'));
      } else {
        setErr(ae.detail || errorText(ae.code) || t('templates.deployError'));
      }
    },
  });

  const templates = q.data?.templates ?? [];
  const filtered = templates.filter((tpl) => {
    if (category !== 'all' && tpl.category !== category) return false;
    if (search.trim()) {
      const s = search.trim().toLowerCase();
      const desc = (isEs ? tpl.descriptionEs : tpl.descriptionEn).toLowerCase();
      return tpl.name.toLowerCase().includes(s) || tpl.id.toLowerCase().includes(s) || desc.includes(s);
    }
    return true;
  });

  const activeConflicts = selected
    ? selected.defaultPorts.filter((p) => {
        const entered = Number(ports[p.key]);
        return p.inUse && entered === p.defaultPort;
      })
    : [];

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !projectName.trim()) return;
    setErr(null);
    deployMut.mutate();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('templates.title')}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-surface text-ink border border-border rounded-card p-5 flex flex-col gap-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2.5">
            {selected && (
              <button
                type="button"
                onClick={() => {
                  setSelected(null);
                  setErr(null);
                }}
                aria-label={t('templates.back')}
                className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 border border-border grid place-items-center text-muted hover:text-ink cursor-pointer"
              >
                <span aria-hidden className="ms text-[18px]">arrow_back</span>
              </button>
            )}
            <span aria-hidden className="ms text-[22px] text-[var(--accent)]">apps</span>
            <div>
              <h3 className="font-title text-lg font-bold leading-tight">
                {selected ? selected.name : t('templates.title')}
              </h3>
              <p className="text-xs text-muted">
                {selected
                  ? (isEs ? selected.descriptionEs : selected.descriptionEn)
                  : t('templates.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('detail.close')}
            className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 border border-border grid place-items-center text-muted hover:text-ink cursor-pointer"
          >
            <span aria-hidden className="ms text-[18px]">close</span>
          </button>
        </div>

        {!selected ? (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`h-8 px-3 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                      category === cat
                        ? 'bg-selected-bg text-selected-ink border-[var(--selected-bg)]'
                        : 'bg-surface-2 border-border text-ink hover:bg-surface-3'
                    }`}
                  >
                    {t(`templates.categories.${cat}`)}
                  </button>
                ))}
              </div>
              <span className="flex-1" />
              <label className="c-search w-full sm:w-52">
                <span className="ms">search</span>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('templates.searchPlaceholder')}
                  aria-label={t('templates.searchPlaceholder')}
                />
              </label>
            </div>

            {q.isLoading ? (
              <p className="text-sm text-muted py-6 text-center">{t('list.loading')}</p>
            ) : q.isError ? (
              <ErrorText>{errorText((q.error as ApiError)?.code ?? 'http_error')}</ErrorText>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {filtered.map((tpl) => {
                  const busyPorts = tpl.defaultPorts.filter((p) => p.inUse);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => pickTemplate(tpl)}
                      className="text-left rounded-2xl border border-border bg-surface-2/60 hover:border-[var(--accent)] hover:bg-surface-2 p-3.5 flex flex-col gap-2 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        <img
                          src={`${ICONS_CDN}/${tpl.icon}.svg`}
                          alt=""
                          className="w-8 h-8 rounded-lg bg-surface p-1 border border-border shrink-0 object-contain"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <b className="text-[13.5px] text-ink truncate">{tpl.name}</b>
                            <span className="px-1.5 py-0.5 rounded-md bg-surface border border-border text-[10px] font-medium text-muted">
                              {t(`templates.categories.${tpl.category}`)}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-muted truncate">
                            {tpl.defaultPorts.map((p) => `${p.defaultPort}/${p.proto}`).join(' · ')}
                          </div>
                        </div>
                      </div>
                      <p className="text-xs text-muted leading-snug line-clamp-2">
                        {isEs ? tpl.descriptionEs : tpl.descriptionEn}
                      </p>
                      {busyPorts.length > 0 && (
                        <div className="text-[11px] text-amber-500 flex items-center gap-1">
                          <span aria-hidden className="ms text-[14px]">warning</span>
                          <span>
                            {t('templates.portBusyHint', {
                              ports: busyPorts.map((p) => p.defaultPort).join(', '),
                            })}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
                {filtered.length === 0 && (
                  <p className="text-xs text-muted col-span-full py-6 text-center">{t('templates.empty')}</p>
                )}
              </div>
            )}
          </>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Field
              label={t('list.create.name')}
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}"
              required
              autoFocus
            />

            {selected.defaultPorts.length > 0 && (
              <div className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-2.5">
                <b className="text-xs uppercase tracking-wider text-muted">{t('templates.portsTitle')}</b>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {selected.defaultPorts.map((p) => {
                    const entered = Number(ports[p.key]);
                    const conflicts = p.inUse && entered === p.defaultPort;
                    return (
                      <label key={p.key} className="flex flex-col gap-1 text-xs">
                        <span className="text-muted flex items-center justify-between gap-2">
                          <span>{p.label} ({p.proto.toUpperCase()})</span>
                          <code className="font-mono text-[10.5px] opacity-75">{p.key}</code>
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          required
                          value={ports[p.key] ?? ''}
                          onChange={(e) => setPorts((prev) => ({ ...prev, [p.key]: e.target.value }))}
                          className={`h-9 rounded-xl bg-surface border px-2.5 text-xs font-mono text-ink ${
                            conflicts ? 'border-amber-500' : 'border-border'
                          }`}
                        />
                        {conflicts && (
                          <span className="text-[11px] text-amber-500">
                            {t('templates.portOccupiedBy', {
                              port: p.defaultPort,
                              owner: p.owners.map((o) => o.name).join(', '),
                            })}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {selected.envVars.length > 0 && (
              <div className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-2.5">
                <b className="text-xs uppercase tracking-wider text-muted">{t('templates.envTitle')}</b>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {selected.envVars.map((v) => (
                    <label key={v.key} className="flex flex-col gap-1 text-xs">
                      <span className="text-muted flex items-center justify-between gap-2">
                        <span>{v.label}</span>
                        <code className="font-mono text-[10.5px] opacity-75">{v.key}</code>
                      </span>
                      <input
                        type={v.secret ? 'password' : 'text'}
                        value={envVals[v.key] ?? ''}
                        onChange={(e) => setEnvVals((prev) => ({ ...prev, [v.key]: e.target.value }))}
                        placeholder={
                          v.generateHexBytes
                            ? t('templates.autoGeneratedSecret')
                            : (v.defaultValue ?? '')
                        }
                        className="h-9 rounded-xl bg-surface border border-border px-2.5 text-xs font-mono text-ink"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}

            {err && <ErrorText>{err}</ErrorText>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                {t('list.create.cancel')}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!projectName.trim() || deployMut.isPending || activeConflicts.length > 0}
              >
                <span aria-hidden className={`ms text-[17px] ${deployMut.isPending ? 'animate-spin' : ''}`}>
                  {deployMut.isPending ? 'progress_activity' : 'rocket_launch'}
                </span>
                {deployMut.isPending ? t('templates.deploying') : t('templates.deploy')}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
