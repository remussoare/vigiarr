import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AiProvider, ServiceId } from '@vigiarr/shared';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, Field, errorText } from '../../ui/kit';
import { ServiceIcon, statusOf, type ConnectionView, type Test } from './Connections';
import { useFormat } from '../../i18n/useFormat';
import { fmtTokens } from '../../ui/format';

type AiService = 'claude' | 'gemini' | 'openrouter' | 'opencode' | 'ollama' | 'openai';

/** The notes for each provider are in `settings-ai:providers.<id>`.
 * AI providers: the usual URL goes under "Advanced"; it almost never needs touching. */
const PROVIDERS: { id: AiService; name: string; url: string; keyUrl?: string; keyOptional?: boolean }[] = [
  { id: 'claude', name: 'Anthropic Claude', url: 'https://api.anthropic.com/v1', keyUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'gemini', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta', keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  { id: 'opencode', name: 'OpenCode Go', url: 'https://opencode.ai/zen/go/v1', keyUrl: 'https://opencode.ai/docs/go/' },
  { id: 'ollama', name: 'Ollama', url: 'http://localhost:11434', keyOptional: true },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
];

interface Settings { aiProvider?: AiProvider; aiModel?: string }
/** Spend of the current month for a provider. */
interface MonthUsage { tokens: number; generations: number; costUsd?: number }
interface Models { models: string[]; recommended?: string }

const isConnected = (c?: ConnectionView) => !!c?.url && c.lastStatus === 'ok';

function AiRow({ p, c, inUse, month }: { p: (typeof PROVIDERS)[number]; c: ConnectionView; inUse: boolean; month?: MonthUsage }) {
  const { t } = useTranslation('settings-ai');
  const f = useFormat();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [url, setUrl] = useState(c.url || p.url);
  const [test, setTest] = useState<Test>();
  const [error, setError] = useState<string>();
  const st = statusOf(c, test);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'connections'] });
    qc.invalidateQueries({ queryKey: ['admin', 'rules', 'ai-status'] });
    qc.invalidateQueries({ queryKey: ['admin', 'ai-models'] });
  };

  // A single action: save and test (the saved state is that of the test).
  const connect = useMutation({
    mutationFn: async () => {
      await api(`/admin/connections/${p.id}`, { method: 'PUT', json: apiKey ? { url: url.trim() || p.url, apiKey } : { url: url.trim() || p.url } });
      return api<Test>(`/admin/connections/${p.id}/test`, { method: 'POST' });
    },
    onSuccess: (t) => {
      setTest(t);
      setApiKey('');
      setError(undefined);
      refresh();
    },
    onError: (e: ApiError) => setError(e.code === 'invalid_body' ? t('invalidUrl') : errorText(e.code)),
  });
  const disconnect = useMutation({
    mutationFn: () => api(`/admin/connections/${p.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setTest(undefined);
      setUrl(p.url);
      refresh();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    connect.mutate();
  }

  const sub = c.url ? (c.apiKeyHint ? t('row.key', { hint: c.apiKeyHint }) : t('row.noKey')) : t(`providers.${p.id}`);
  return (
    <section aria-label={p.name} className={`item rounded-2xl mb-1.5 ${open ? 'ring-2 ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : ''}`}>
      <div className="grid grid-cols-[30px_minmax(0,1fr)_auto] md:grid-cols-[30px_minmax(160px,1fr)_240px_auto] gap-3 items-center px-2.5 py-2">
        <ServiceIcon service={p.id as ServiceId} />
        <div className="min-w-0">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="name-link c-name text-left">{p.name}</button>
          <div className="c-sub !text-[11.5px] truncate">{sub}{inUse && <span className="ml-1.5 text-[var(--accent)] font-semibold">· {t('row.inUse')}</span>}</div>
          {month && month.generations > 0 && (
            <div className="c-sub !text-[11.5px] font-mono">
              {t('row.month', { tokens: fmtTokens(month.tokens), count: month.generations })}
              {month.costUsd !== undefined && ` · ${f.number(month.costUsd, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} $`}
            </div>
          )}
        </div>
        <span className="hidden md:block">
          <span className={`d-chip d-chip-${st.tone === 'ok' ? 'ok' : st.tone === 'bad' ? 'bad' : 'skip'}`}>
            {st.tone === 'ok' && <span aria-hidden className="ms text-[15px] text-[var(--accent)]">check_circle</span>}
            {st.tone === 'bad' && <i className="w-[7px] h-[7px] rounded-full inline-block bg-[var(--bad-ink)]" />}
            {c.url ? st.text : t('row.notConnected')}
          </span>
        </span>
        <button type="button" aria-label={open ? t('row.hide') : t('row.edit')} onClick={() => setOpen((o) => !o)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2 justify-self-end">
          <span aria-hidden className="ms text-[19px]">{open ? 'expand_less' : 'expand_more'}</span>
        </button>
      </div>
      {open && (
        <form onSubmit={submit} className="px-3 pb-3 flex flex-col gap-3">
          <Field
            label={t('form.apiKey')}
            type="password"
            autoComplete="off"
            placeholder={c.apiKeyHint ? t('form.keySaved', { hint: c.apiKeyHint }) : p.keyOptional ? t('form.keyOptional') : t('form.keyPaste')}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          {p.keyUrl && (
            <a href={p.keyUrl} target="_blank" rel="noreferrer" className="text-xs text-[var(--accent)] -mt-2 inline-flex items-center gap-1 self-start">
              {t('form.getKey')} <span aria-hidden className="ms text-[14px]">open_in_new</span>
            </a>
          )}
          <details className="text-sm">
            <summary className="c-sub cursor-pointer select-none">{t('form.advanced')}</summary>
            <div className="mt-2"><Field label="URL" placeholder={p.url} value={url} onChange={(e) => setUrl(e.target.value)} /></div>
          </details>
          {st.tone === 'bad' && (
            <div className="d-why !bg-[var(--bad-bg)]">
              <span aria-hidden className="ms" style={{ color: 'var(--bad-ink)' }}>error</span>
              <div><b className="text-[13px]">{st.text}</b><div className="c-sub !text-[11.5px]">{p.id === 'ollama' ? t('form.checkKeyOllama') : t('form.checkKey')}</div></div>
            </div>
          )}
          <ErrorText>{error}</ErrorText>
          <div className="flex gap-2 flex-wrap items-center">
            <Button size="sm" disabled={connect.isPending || (!apiKey && !c.apiKeyHint && !p.keyOptional)}>{connect.isPending ? t('form.testing') : t('form.saveAndTest')}</Button>
            {c.url && (
              <Button type="button" variant="ghost" size="sm" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>{t('form.disconnect')}</Button>
            )}
            <span className="c-sub ml-auto">{t('form.keysEncrypted')}</span>
          </div>
        </form>
      )}
    </section>
  );
}

/** "Artificial intelligence" group of Connections: providers, which one is used and with which model. */
export function AiConnections({ conns }: { conns: ConnectionView[] }) {
  const { t } = useTranslation('settings-ai');
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<Settings>('/admin/settings') });
  const usage = useQuery({ queryKey: ['admin', 'rules', 'ai-usage'], queryFn: () => api<{ month: string; providers: Record<string, MonthUsage> }>('/admin/rules/ai-usage'), staleTime: 60_000 });
  const byId = new Map(conns.map((c) => [c.service, c]));
  const connected = PROVIDERS.filter((p) => isConnected(byId.get(p.id)));
  const chosen = settings.data?.aiProvider ?? 'auto';
  // On automatic: the first connected one (same order the server uses).
  const autoOrder: AiService[] = ['ollama', 'claude', 'gemini', 'openrouter', 'opencode', 'openai'];
  const active: AiService | undefined =
    chosen === 'auto' ? autoOrder.find((id) => isConnected(byId.get(id))) : connected.some((p) => p.id === chosen) ? (chosen as AiService) : undefined;
  const pickModel = chosen !== 'auto' && chosen !== 'offline' && active === chosen;

  const models = useQuery({
    queryKey: ['admin', 'ai-models', active],
    queryFn: () => api<Models>(`/admin/connections/${active}/models`),
    enabled: pickModel,
    staleTime: 5 * 60_000,
  });
  const save = useMutation({
    mutationFn: (json: Settings) => api('/admin/settings', { method: 'PUT', json }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      qc.invalidateQueries({ queryKey: ['admin', 'rules', 'ai-status'] });
    },
  });

  const useValue = chosen === 'offline' || chosen === 'auto' || connected.some((p) => p.id === chosen) ? chosen : 'auto';
  return (
    <Card className="!p-4">
      <section aria-label={t('title')}>
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <b className="text-[15px]">{t('title')}</b>
          <span className="c-sub">{t('subtitle')}</span>
        </div>
        <div className="flex items-end gap-3 flex-wrap mb-3">
          {connected.length === 0 ? (
            <p className="c-sub !text-[12.5px]">{t('connectFirst')}</p>
          ) : (
            <>
              <label className="flex flex-col gap-1 text-xs c-sub">
                {t('use.label')}
                <select
                  aria-label={t('use.label')}
                  className="h-9 px-2.5 rounded-xl bg-surface-2 border border-border text-sm text-ink"
                  value={useValue}
                  onChange={(e) => save.mutate({ aiProvider: e.target.value as AiProvider })}
                >
                  <option value="auto">{t('use.auto')}</option>
                  {connected.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              {pickModel && (
                <label className="flex flex-col gap-1 text-xs c-sub min-w-[240px]">
                  {t('model.label')}
                  <select
                    aria-label={t('model.label')}
                    className="h-9 px-2.5 rounded-xl bg-surface-2 border border-border text-sm text-ink"
                    value={settings.data?.aiModel ?? ''}
                    disabled={!models.data?.models.length}
                    onChange={(e) => save.mutate({ aiProvider: chosen, aiModel: e.target.value })}
                  >
                    <option value="">{models.isLoading ? t('model.loading') : models.data?.recommended ? t('model.recommended', { model: models.data.recommended }) : t('model.failed')}</option>
                    {(models.data?.models ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
              )}
              {!pickModel && active && <span className="c-sub !text-[12.5px] pb-2">{t('model.now', { name: PROVIDERS.find((p) => p.id === active)?.name })}</span>}
            </>
          )}
        </div>
        {PROVIDERS.map((p) => (
          <AiRow key={p.id} p={p} c={byId.get(p.id) ?? { service: p.id as ServiceId, url: '', apiKeyHint: null, lastStatus: 'unset', lastError: null, lastCheckedAt: null }} inUse={active === p.id} month={usage.data?.providers[p.id]} />
        ))}
      </section>
    </Card>
  );
}
