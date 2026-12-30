import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { type AiUsage, type AutomationRule, type RuleCategory } from '@vigiarr/shared';
import { api, ApiError } from '../../api';
import { Button, Card, useConfirm } from '../../ui/kit';
import { describeRule } from './automations/rule-text';
import { AiErrorTerminal, AiLive, AiResultTerminal, AiStatusLine, IdeasPopover, type AiContextEstimate } from './AiTerminal';
import { useFormat } from '../../i18n/useFormat';
import type { Device } from '../casa/types';

interface RuleRunItem {
  id: number;
  ruleId: string;
  ruleName: string;
  triggerInfo: string;
  status: 'ok' | 'error';
  durationMs: number;
  detail: string | null;
  at: number;
}

function RuleRunsPanel({ ruleId }: { ruleId: string }) {
  const { t } = useTranslation('automations');
  const fmt = useFormat();
  const q = useQuery({
    queryKey: ['admin', 'rules', ruleId, 'runs'],
    queryFn: () => api<{ runs: RuleRunItem[] }>(`/admin/rules/${encodeURIComponent(ruleId)}/runs`),
    staleTime: 5_000,
  });
  const runs = q.data?.runs ?? [];
  return (
    <div className="col-span-3 pt-2 mt-1 border-t border-border/70 flex flex-col gap-1.5 text-xs">
      <div className="font-semibold text-muted">{t('list.runsTitle')}</div>
      {q.isLoading ? (
        <span className="c-sub">…</span>
      ) : runs.length === 0 ? (
        <span className="c-sub">{t('list.runsEmpty')}</span>
      ) : (
        <ul className="flex flex-col gap-1 max-h-48 overflow-y-auto">
          {runs.slice(0, 15).map((run) => (
            <li key={run.id} className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-surface-2 border border-border/60">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${run.status === 'ok' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}`}>
                  {run.status === 'ok' ? t('list.runsStatusOk') : t('list.runsStatusError')}
                </span>
                <span className="truncate text-ink">{run.triggerInfo}</span>
                {run.detail && <span className="truncate text-muted hidden sm:inline">· {run.detail}</span>}
              </div>
              <span className="font-mono text-[11px] text-muted shrink-0 tabular-nums">
                {run.durationMs}ms · {fmt.dateTime(run.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface GeneratedRule {
  rule: AutomationRule;
  yaml: string;
  problems: string[];
  note: string;
}

interface GeneratedAiResult {
  rule: AutomationRule;
  yaml: string;
  /** All the rules of the request; an old server only sends `rule`. */
  rules?: GeneratedRule[];
  explanation: string;
  source?: string;
  model?: string;
  /** What the generation cost (an old server does not send it). */
  usage?: AiUsage;
}

interface AiStatus {
  activeProvider: string;
  model: string;
  configured: boolean;
}

const CATEGORIES: ('todas' | RuleCategory)[] = ['todas', 'casa', 'seguridad', 'docker', 'servidor', 'media', 'hibrido'];

const ICON: Record<RuleCategory, string> = {
  casa: 'home',
  seguridad: 'shield',
  docker: 'deployed_code',
  servidor: 'dns',
  media: 'movie',
  hibrido: 'auto_mode',
};

const EDITOR = '/ajustes/automatizaciones';

/** After this many seconds without a response the request is considered lost (the server gives up at 100 s). */
const AI_CLIENT_LIMIT_S = 100;

/** Generated rules still pending review survive opening the editor with one of them. */
let pendingAi: GeneratedAiResult | null = null;
/** For tests: forgets whatever was left pending. */
export function clearPendingAi() {
  pendingAi = null;
}

function ago(t: TFunction<'automations'>, ts?: number): string {
  if (!ts) return t('list.ago.never');
  const m = Math.floor((Date.now() - ts) / 60_000);
  if (m < 1) return t('list.ago.moment');
  if (m < 60) return t('list.ago.minutes', { n: m });
  const h = Math.floor(m / 60);
  return h < 24 ? t('list.ago.hours', { n: h }) : t('list.ago.days', { n: Math.floor(h / 24) });
}

function Modal({ label, onClose, wide, children }: { label: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className={`w-full ${wide ? 'max-w-3xl' : 'max-w-2xl'} max-h-[90vh] overflow-y-auto bg-surface border border-border rounded-card p-5 flex flex-col gap-4 shadow-xl`}
        style={{ background: 'var(--menu-bg, var(--surface))' }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function AutomationsSettings() {
  const { t } = useTranslation('automations');
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const { ask, dlg } = useConfirm();
  const rules = useQuery({ queryKey: ['admin', 'rules'], queryFn: () => api<AutomationRule[]>('/admin/rules') });
  const templates = useQuery({ queryKey: ['admin', 'rules', 'templates'], queryFn: () => api<AutomationRule[]>('/admin/rules/templates') });
  const ai = useQuery({ queryKey: ['admin', 'rules', 'ai-status'], queryFn: () => api<AiStatus>('/admin/rules/ai-status') });
  const connected = !!ai.data?.configured && ai.data.activeProvider !== 'offline';
  // The weight of the context that will be sent (the server keeps it for ~60 s).
  const estimate = useQuery({ queryKey: ['admin', 'rules', 'ai-context-estimate'], queryFn: () => api<AiContextEstimate>('/admin/rules/ai-context-estimate'), enabled: connected, staleTime: 60_000 });
  const devices = useQuery({ queryKey: ['admin', 'casa', 'devices'], queryFn: () => api<{ devices: { id: string; name: string }[] }>('/admin/casa/devices'), staleTime: 60_000 });
  const casa = useQuery({ queryKey: ['casa'], queryFn: () => api<{ devices?: Record<string, Device> }>('/casa'), staleTime: 30_000 });
  const names = useMemo(() => {
    const m = new Map((devices.data?.devices ?? []).map((d) => [d.id, d.name]));
    for (const d of Object.values(casa.data?.devices ?? {})) m.set(d.id, d.name); // the name from Settings › Home takes precedence
    return m;
  }, [devices.data, casa.data]);
  const kinds = useMemo(() => new Map(Object.entries(casa.data?.devices ?? {})), [casa.data]);

  const [category, setCategory] = useState<'todas' | RuleCategory>('todas');
  const [search, setSearch] = useState('');
  const [prompt, setPrompt] = useState('');
  const [aiResult, setAiResultState] = useState<GeneratedAiResult | null>(pendingAi);
  const setAiResult = (r: GeneratedAiResult | null) => {
    pendingAi = r;
    setAiResultState(r);
  };
  const [elapsed, setElapsed] = useState(0);
  // Each request carries its own number: if it is considered lost at 100 s, its late response is ignored.
  const runId = useRef(0);
  const [aiError, setAiError] = useState<{ message: string; usage?: AiUsage } | null>(null);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const bulb = useRef<HTMLButtonElement>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [runsRuleId, setRunsRuleId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const say = (text: string, bad = false) => {
    setToast({ text, bad });
    setTimeout(() => setToast(null), 4000);
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'rules'] });
  // The editor reports back on return ("saved", "deleted").
  useEffect(() => {
    const t = (loc.state as { toast?: string } | null)?.toast;
    if (t) {
      say(t);
      nav(EDITOR, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.state]);

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api<AutomationRule>(`/admin/rules/${id}/toggle`, { method: 'PATCH', json: { enabled } }),
    onSuccess: (r) => {
      qc.setQueryData<AutomationRule[]>(['admin', 'rules'], (old) => (old ?? []).map((x) => (x.id === r.id ? r : x)));
      say(t(r.enabled ? 'list.toggled.on' : 'list.toggled.off', { name: r.name }));
    },
    // The server explains what is missing before it can be enabled.
    onError: (e: ApiError) => say(e.message, true),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      say(t('list.deleted'));
    },
  });
  const quickTest = useMutation({
    mutationFn: (rule: AutomationRule) =>
      api<{ results: Array<{ label: string; ok: boolean; detail: string }> }>('/admin/rules/test', {
        method: 'POST',
        json: { rule: { ...rule, yaml: undefined } },
      }),
    onSuccess: (res, rule) => {
      const allOk = res.results.every((r) => r.ok);
      say(t(allOk ? 'list.testOk' : 'list.testFail', { name: rule.name }), !allOk);
    },
    onError: (e: ApiError) => say(e.message, true),
  });
  const generate = useMutation({
    mutationFn: async (p: string) => {
      const id = ++runId.current;
      const r = await api<GeneratedAiResult>('/admin/rules/ai-generate', { method: 'POST', json: { prompt: p } });
      return { id, r };
    },
    onSuccess: ({ id, r }) => {
      if (id !== runId.current) return;
      setAiResult({ ...r, rules: r.rules?.length ? r.rules : [{ rule: r.rule, yaml: r.yaml, problems: [], note: '' }] });
      setAiError(null);
      spent();
    },
    onError: (e: ApiError) => {
      setAiError({ message: e.message, usage: e.data?.usage as AiUsage | undefined });
      setAiResult(null);
      spent();
    },
  });
  /** After a generation, the month's running total and (if the rules change) the context change. */
  function spent() {
    qc.invalidateQueries({ queryKey: ['admin', 'rules', 'ai-usage'] });
  }
  // Live terminal seconds counter and maximum deadline on the client.
  useEffect(() => {
    if (!generate.isPending) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [generate.isPending]);
  useEffect(() => {
    if (generate.isPending && elapsed > AI_CLIENT_LIMIT_S) {
      runId.current++;
      generate.reset();
      setAiError({ message: t('list.ai.timeout', { seconds: AI_CLIENT_LIMIT_S }) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elapsed]);
  // Saves the rules one by one; those that fail stay on screen.
  const saveGenerated = useMutation({
    mutationFn: async (items: GeneratedRule[]) => {
      const saved: string[] = [];
      let failure: ApiError | null = null;
      for (const it of items) {
        try {
          const r = await api<AutomationRule>('/admin/rules', { method: 'POST', json: { rule: it.rule } });
          saved.push(r.id);
        } catch (e) {
          failure = e as ApiError;
          break;
        }
      }
      return { saved, items, failure };
    },
    onSuccess: ({ saved, items, failure }) => {
      refresh();
      const left = items.filter((i) => !saved.includes(i.rule.id));
      if (aiResult) setAiResult(left.length ? { ...aiResult, rules: left } : null);
      if (!left.length) setPrompt('');
      if (failure) say(failure.message, true);
      else if (items.length === 1) say(t(items[0].rule.enabled ? 'list.savedActive' : 'list.savedPaused', { name: items[0].rule.name }));
      else say(t('list.savedMany', { count: items.length }));
    },
  });

  const list = (rules.data ?? []).filter(
    (r) => (category === 'todas' || r.category === category) && (!search.trim() || `${r.name} ${r.description}`.toLowerCase().includes(search.trim().toLowerCase())),
  );

  function onGenerate(e: FormEvent) {
    e.preventDefault();
    if (prompt.trim()) generate.mutate(prompt.trim());
  }

  return (
    <div className="flex flex-col gap-4">
      {dlg}
      {toast && (
        <div role="status" className={`fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-xl border text-sm shadow-lg ${toast.bad ? 'bg-[var(--bad-bg)] border-[var(--bad-ink)] text-ink' : 'bg-surface border-border text-ink'}`}>
          {toast.text}
        </div>
      )}

      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-[240px]">
          <h2 className="text-lg font-bold">{t('list.title')}</h2>
          <p className="c-sub">{t('list.subtitle')}</p>
        </div>
        <Button type="button" variant="ghost" onClick={() => setTemplatesOpen(true)}>
          <span aria-hidden className="ms text-[18px]">library_add</span>{t('list.templates')}
        </Button>
        <Button type="button" onClick={() => nav(`${EDITOR}/nueva`)}>
          <span aria-hidden className="ms text-[18px]">add</span>{t('list.newRule')}
        </Button>
      </div>

      <Card className="!p-4 flex flex-col gap-3 relative">
        <div className="flex items-center gap-2">
          <span aria-hidden className="ms text-[20px] text-[var(--accent)]">auto_awesome</span>
          <b className="text-[14px]">{t('list.ai.title')}</b>
          {connected && (
            <button
              ref={bulb}
              type="button"
              aria-label={t('list.ai.ideas')}
              aria-expanded={ideasOpen}
              onClick={() => setIdeasOpen((o) => !o)}
              className={`w-8 h-8 rounded-[10px] grid place-items-center bg-surface-2 border ${ideasOpen ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-border text-[var(--ink-2,var(--muted))]'}`}
            >
              <span aria-hidden className="ms text-[19px]">lightbulb</span>
            </button>
          )}
        </div>
        {ideasOpen && <IdeasPopover onPick={setPrompt} onClose={() => { setIdeasOpen(false); bulb.current?.focus(); }} />}
        <form onSubmit={onGenerate} className="flex gap-2 items-center">
          <input
            aria-label={t('list.ai.promptLabel')}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t('list.ai.promptPlaceholder')}
            disabled={!connected || generate.isPending}
            className="flex-1 min-w-0 h-[42px] px-3.5 rounded-[13px] bg-surface-2 border border-border text-sm text-ink placeholder:text-muted"
          />
          <button
            type="submit"
            aria-label={t('list.ai.generate')}
            aria-busy={generate.isPending}
            disabled={!connected || !prompt.trim() || generate.isPending}
            className="kit-btn kit-btn-pri w-[42px] h-[42px] rounded-full grid place-items-center flex-none bg-selected-bg text-selected-ink disabled:opacity-45"
          >
            {generate.isPending
              ? <span aria-hidden className="w-[18px] h-[18px] rounded-full border-[2.5px] border-current/25 border-t-current animate-spin" style={{ borderColor: 'color-mix(in srgb, currentColor 25%, transparent)', borderTopColor: 'currentColor' }} />
              : <span aria-hidden className="ms text-[20px]">arrow_upward</span>}
          </button>
        </form>
        {connected ? (
          generate.isPending
            ? <AiLive provider={ai.data!.activeProvider} model={ai.data!.model} estimate={estimate.data} seconds={elapsed} />
            : <AiStatusLine provider={ai.data!.activeProvider} model={ai.data!.model} estimate={estimate.data} />
        ) : (
          <span className="c-sub">
            <Trans t={t} i18nKey="list.ai.notConnected" components={{ conn: <Link to="/ajustes/conexiones" className="text-[var(--accent)] font-semibold" /> }} />
          </span>
        )}
        {aiError && !generate.isPending && <AiErrorTerminal message={aiError.message} usage={aiError.usage} />}
        {aiResult && (aiResult.rules ?? []).length === 1 && (() => {
          const only = aiResult.rules![0];
          return (
            <div className="item rounded-2xl p-3 flex flex-col gap-2">
              <b className="text-[14px]">{only.rule.name}</b>
              <p className="text-[13px]">{describeRule(only.rule, names, kinds)}</p>
              <p className="c-sub !text-[12.5px] whitespace-pre-line">{aiResult.explanation}</p>
              <div className="flex gap-2 flex-wrap">
                <Button size="sm" type="button" disabled={saveGenerated.isPending} onClick={() => saveGenerated.mutate([only])}>
                  {only.rule.enabled ? t('list.ai.saveActive') : t('list.ai.savePaused')}
                </Button>
                <Button size="sm" type="button" variant="ghost" onClick={() => { nav(`${EDITOR}/nueva`, { state: { rule: only.rule } }); setAiResult(null); }}>{t('list.ai.reviewFirst')}</Button>
                <Button size="sm" type="button" variant="ghost" onClick={() => setAiResult(null)}>{t('list.ai.discard')}</Button>
              </div>
            </div>
          );
        })()}
        {aiResult && (aiResult.rules ?? []).length > 1 && (
          <div className="flex flex-col gap-2">
            <p className="c-sub !text-[12.5px] whitespace-pre-line">{aiResult.explanation}</p>
            <ul className="flex flex-col gap-1.5">
              {aiResult.rules!.map((g) => (
                <li key={g.rule.id} className="item rounded-2xl p-3 flex flex-col gap-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <b className="text-[14px] flex-1 min-w-0">{g.rule.name}</b>
                    <Button size="sm" type="button" variant="ghost" aria-label={t('list.editNamed', { name: g.rule.name })} onClick={() => { nav(`${EDITOR}/nueva`, { state: { rule: g.rule } }); setAiResult({ ...aiResult, rules: aiResult.rules!.filter((x) => x.rule.id !== g.rule.id) }); }}>{t('list.ai.edit')}</Button>
                    <Button size="sm" type="button" variant="ghost" aria-label={t('list.ai.discardNamed', { name: g.rule.name })} onClick={() => { const left = aiResult.rules!.filter((x) => x.rule.id !== g.rule.id); setAiResult(left.length ? { ...aiResult, rules: left } : null); }}>{t('list.ai.discard')}</Button>
                  </div>
                  <p className="text-[13px]">{describeRule(g.rule, names, kinds)}</p>
                  {(g.problems.length > 0 || !g.rule.enabled) && (
                    <p className="c-sub !text-[12.5px]" style={g.problems.length ? { color: 'var(--bad-ink)' } : undefined}>
                      {g.problems.length ? t('list.ai.pausedUntilFixed', { problems: g.problems.join(' ') }) : t('list.ai.pausedReview')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" type="button" disabled={saveGenerated.isPending} onClick={() => saveGenerated.mutate(aiResult.rules!)}>{t('list.ai.saveAll')}</Button>
              <Button size="sm" type="button" variant="ghost" onClick={() => setAiResult(null)}>{t('list.ai.discardAll')}</Button>
            </div>
          </div>
        )}
        {aiResult?.usage && !generate.isPending && (
          <AiResultTerminal usage={aiResult.usage} model={aiResult.model} provider={aiResult.source} ruleCount={aiResult.rules?.length ?? 1} estimate={estimate.data} />
        )}
      </Card>

      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <b className="text-[15px]">{t('list.rules')}</b>
          <span className="c-sub">{(rules.data ?? []).length}</span>
          <input
            aria-label={t('list.searchRule')}
            type="search"
            placeholder={t('list.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ml-auto h-9 px-3 rounded-xl bg-surface-2 border border-border text-sm text-ink w-48"
          />
        </div>
        <div className="c-seg self-start flex-wrap" role="radiogroup" aria-label={t('list.category')}>
          {CATEGORIES.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={category === c} onClick={() => setCategory(c)}>{t(`list.categories.${c}`)}</button>
          ))}
        </div>
        {list.length === 0 ? (
          <p className="c-sub py-6 text-center">
            {(rules.data ?? []).length === 0 ? t('list.empty') : t('list.noMatch')}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {list.map((r) => (
              <li key={r.id} className="item rounded-2xl px-3 py-2.5 grid grid-cols-[32px_minmax(0,1fr)_auto] gap-3 items-center">
                <span aria-hidden className="ms text-[20px] text-[var(--muted)] justify-self-center">{ICON[r.category] ?? 'auto_mode'}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <b className="text-[14px] truncate">{r.name}</b>
                    {!r.enabled && <span className="d-chip d-chip-skip">{t('list.paused')}</span>}
                    {r.aiGenerated && <span aria-label={t('list.aiCreated')} title={t('list.aiCreated')} className="ms text-[15px] text-[var(--accent)]">auto_awesome</span>}
                  </div>
                  <div className="text-[12.5px] text-[var(--ink-2,var(--muted))] truncate">{describeRule(r, names, kinds)}</div>
                  <div className="c-sub !text-[11.5px]">{t('list.lastTime', { when: ago(t, r.lastTriggeredAt) })}{r.triggerCount ? ` · ${t('list.times', { count: r.triggerCount })}` : ''}</div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={r.enabled}
                    aria-label={t('list.activateNamed', { name: r.name })}
                    disabled={toggle.isPending && toggle.variables?.id === r.id}
                    onClick={() => toggle.mutate({ id: r.id, enabled: !r.enabled })}
                    className={`w-10 h-6 rounded-full relative transition-colors ${r.enabled ? 'bg-[var(--toggle,var(--accent))]' : 'bg-surface-2 border border-border'}`}
                  >
                    <span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${r.enabled ? 'left-5' : 'left-1'}`} />
                  </button>
                  <button
                    type="button"
                    title={t('list.testRule')}
                    aria-label={t('list.testNamed', { name: r.name })}
                    disabled={quickTest.isPending && quickTest.variables?.id === r.id}
                    onClick={() => quickTest.mutate(r)}
                    className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2 disabled:opacity-45"
                  >
                    <span aria-hidden className="ms text-[18px]">science</span>
                  </button>
                  <button
                    type="button"
                    title={t('list.runsTitle')}
                    aria-label={t('list.runsNamed', { name: r.name })}
                    aria-expanded={runsRuleId === r.id}
                    onClick={() => setRunsRuleId(runsRuleId === r.id ? null : r.id)}
                    className={`c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2 ${runsRuleId === r.id ? 'bg-surface-2 text-[var(--accent)]' : ''}`}
                  >
                    <span aria-hidden className="ms text-[18px]">history</span>
                  </button>
                  <button type="button" title={t('list.editRule')} aria-label={t('list.editNamed', { name: r.name })} onClick={() => nav(`${EDITOR}/${encodeURIComponent(r.id)}`)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2">
                    <span aria-hidden className="ms text-[18px]">edit</span>
                  </button>
                  <button
                    type="button"
                    title={t('list.deleteRule')}
                    aria-label={t('list.deleteNamed', { name: r.name })}
                    onClick={() => ask({ title: t('list.delete.title'), message: t('list.delete.message', { name: r.name }), confirmLabel: t('list.delete.confirm'), danger: true, run: () => remove.mutate(r.id) })}
                    className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2"
                  >
                    <span aria-hidden className="ms text-[18px]">delete</span>
                  </button>
                </div>
                {runsRuleId === r.id && <RuleRunsPanel ruleId={r.id} />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {templatesOpen && (
        <Modal label={t('list.templates')} onClose={() => setTemplatesOpen(false)}>
          <div className="flex items-center gap-3">
            <h3 className="text-base font-bold flex-1">{t('list.templates')}</h3>
            <button type="button" aria-label={t('list.close')} onClick={() => setTemplatesOpen(false)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2">
              <span aria-hidden className="ms text-[19px]">close</span>
            </button>
          </div>
          <p className="c-sub -mt-2">{t('list.templatesNote')}</p>
          <ul className="flex flex-col gap-1.5">
            {(templates.data ?? []).map((tpl) => (
              <li key={tpl.id} className="item rounded-2xl px-3 py-2.5 grid grid-cols-[32px_minmax(0,1fr)_auto] gap-3 items-center">
                <span aria-hidden className="ms text-[20px] text-[var(--muted)] justify-self-center">{ICON[tpl.category] ?? 'auto_mode'}</span>
                <div className="min-w-0">
                  <b className="text-[14px]">{tpl.name}</b>
                  <div className="text-[12.5px] text-[var(--ink-2,var(--muted))]">{describeRule(tpl, names, kinds)}</div>
                </div>
                <Button
                  size="sm"
                  type="button"
                  onClick={() => {
                    setTemplatesOpen(false);
                    // New id: using a template never overwrites a rule you already have.
                    nav(`${EDITOR}/nueva`, { state: { rule: { ...tpl, id: `rule-${Date.now()}`, enabled: true, triggerCount: 0, lastTriggeredAt: undefined, yaml: undefined } } });
                  }}
                >
                  {t('list.use')}
                </Button>
              </li>
            ))}
          </ul>
        </Modal>
      )}

    </div>
  );
}
