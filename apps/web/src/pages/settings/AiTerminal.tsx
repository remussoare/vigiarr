import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { AiUsage } from '@vigiarr/shared';
import { fmtTokens } from '../../ui/format';
import { useFormat } from '../../i18n/useFormat';
import './ai-terminal.css';

export const PROVIDER_NAME: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter', opencode: 'OpenCode Go', ollama: 'Ollama', openai: 'OpenAI' };

export interface AiContextEstimate {
  available: boolean;
  tokens?: number;
  devices?: number;
  containers?: number;
  rules?: number;
}

/** "3 devices": i18next resolves the plural with `count`; `n` carries the already formatted number. */
const plural = (t: TFunction, key: string, n: number) => t(`terminal.counts.${key}`, { count: n, n: fmtTokens(n) });
const label = (provider: string | undefined) => (provider ? (PROVIDER_NAME[provider] ?? provider) : '');

/** 10-block bar: what share of the total is context (what was sent). */
export function tokenBar(part: number, total: number): string {
  if (total <= 0) return '░'.repeat(10);
  const cells = (part / total) * 10;
  const full = Math.floor(cells);
  const rest = cells - full;
  const partial = rest >= 0.15 && full < 10 ? '▁▂▃▄▅▆▇'[Math.min(6, Math.round(rest * 7) - 1)] : '';
  return '▇'.repeat(full) + partial + '░'.repeat(10 - full - (partial ? 1 : 0));
}

/** The fixed line under the field: provider, model and the weight of the context. */
export function AiStatusLine({ provider, model, estimate }: { provider: string; model: string; estimate?: AiContextEstimate }) {
  const { t } = useTranslation('settings-ai');
  const e = estimate?.available && estimate.tokens !== undefined ? estimate : undefined;
  return (
    <div className="ai-status">
      <span className="ok" aria-hidden>●</span>
      <span>{label(provider)}</span>
      {model && (<><i>/</i><span className="acc">{model}</span></>)}
      {e && (
        <>
          <i>·</i><span>{t('terminal.status.context', { tokens: fmtTokens(e.tokens!) })}</span>
          <i>·</i><span>{t('terminal.status.counts', { devices: plural(t, 'devices', e.devices ?? 0), containers: plural(t, 'containers', e.containers ?? 0), rules: plural(t, 'rules', e.rules ?? 0) })}</span>
        </>
      )}
    </div>
  );
}

/** While the AI thinks: the line turns into a live terminal. */
export function AiLive({ provider, model, estimate, seconds }: { provider: string; model: string; estimate?: AiContextEstimate; seconds: number }) {
  const { t } = useTranslation('settings-ai');
  return (
    <div className="ai-cli" aria-live="off">
      <span className="acc">$</span> {label(provider)}{model ? ` / ${model}` : ''}
      {estimate?.available && estimate.tokens !== undefined && <span className="dim"> · {t('terminal.live.context', { tokens: fmtTokens(estimate.tokens) })}</span>}
      {'\n'}<span className="dim">› {t('terminal.live.sending')}</span> <span className="warn">{seconds} s</span><span className="ai-cur" aria-hidden />
    </div>
  );
}

const Row = ({ k, v, children, tone }: { k: string; v: ReactNode; children?: ReactNode; tone?: 'ok' | 'warn' | 'dim' }) => (
  <div className="ai-row"><span className="ai-k">› {k}</span><span className={`ai-v ${tone ?? ''}`}>{v}</span>{children}</div>
);

/** The cost of the generation, with the app's estimated context (if any) and how many rules came out. */
export function AiResultTerminal({ usage, model, provider, ruleCount, estimate }: { usage: AiUsage; model?: string; provider?: string; ruleCount: number; estimate?: AiContextEstimate }) {
  const { t } = useTranslation('settings-ai');
  const f = useFormat();
  const dec = (n: number, digits: number) => f.number(n, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const ap = usage.estimated ? '≈ ' : '';
  const corrections = Math.max(0, usage.calls - 1);
  const detail = estimate?.available && estimate.devices !== undefined ? t('terminal.result.detail', { devices: plural(t, 'devices', estimate.devices), containers: plural(t, 'containers', estimate.containers ?? 0), rules: plural(t, 'rules', estimate.rules ?? 0) }) : '';
  return (
    <div className="ai-cli" role="group" aria-label={t('terminal.result.aria')}>
      <div><span className="acc">$</span> {t('terminal.command')}{model && <> <span className="dim">{t('terminal.result.modelFlag')}</span> {model}</>}{provider && <span className="dim"> ({label(provider)})</span>}</div>
      <Row k={t('terminal.result.context')} v={`${ap}${fmtTokens(usage.contextTokens)}`}><span className="dim">tok{detail ? `   ${detail}` : ''}</span></Row>
      <Row k={t('terminal.result.response')} v={`${ap}${fmtTokens(usage.outputTokens)}`}><span className="dim">tok   {plural(t, 'rules', ruleCount)}</span></Row>
      {usage.reasoningTokens > 0 && <Row k={t('terminal.result.reasoning')} v={`${ap}${fmtTokens(usage.reasoningTokens)}`}><span className="dim">tok</span></Row>}
      <Row k={t('terminal.result.total')} v={`${ap}${fmtTokens(usage.totalTokens)}`} tone="ok"><span className="bar" aria-hidden>{tokenBar(usage.contextTokens, usage.totalTokens)}</span></Row>
      <Row k={t('terminal.result.time')} v={dec(usage.seconds, 1)}><span className="dim">s   {t('terminal.result.calls', { calls: plural(t, 'calls', usage.calls), corrections: corrections ? plural(t, 'corrections', corrections) : t('terminal.result.noCorrection') })}</span></Row>
      {usage.costUsd !== undefined ? (
        <Row k={t('terminal.result.cost')} v={dec(usage.costUsd, 4)} tone="warn"><span className="dim">$</span></Row>
      ) : (
        <Row k={t('terminal.result.cost')} v="—" tone="dim"><span className="dim">{usage.costNote ?? t('terminal.result.noCost')}</span></Row>
      )}
      <div><span className="ok">✓</span> {plural(t, 'rulesReady', ruleCount)}</div>
    </div>
  );
}

/** If it failed: the error in the terminal, with what was spent up to then. */
export function AiErrorTerminal({ message, usage }: { message: string; usage?: AiUsage }) {
  const { t } = useTranslation('settings-ai');
  return (
    <div className="ai-cli" role="alert">
      <div><span className="acc">$</span> {t('terminal.command')}</div>
      <div>
        <span className="bad">✗</span> {message}
        {usage && <span className="dim"> ({t('terminal.error.usage', { approx: usage.estimated ? '≈ ' : '', tokens: fmtTokens(usage.contextTokens), calls: plural(t, 'calls', usage.calls) })})</span>}
      </div>
      <div className="dim">  <Trans i18nKey="terminal.error.tryAnother" ns="settings-ai" components={{ l: <Link to="/ajustes/conexiones" className="acc" /> }} /></div>
    </div>
  );
}

/** The texts are in `settings-ai:ideas.<group>.<id>`. */
const IDEAS: { group: string; items: { icon: string; id: string; isNew?: boolean }[] }[] = [
  { group: 'casa', items: [
    { icon: 'garage', id: 'garage' },
    { icon: 'wb_twilight', id: 'garden' },
  ] },
  { group: 'servidor', items: [
    { icon: 'hard_drive', id: 'disk' },
    { icon: 'deployed_code', id: 'container' },
  ] },
  { group: 'multimedia', items: [
    { icon: 'movie', id: 'movie' },
    { icon: 'error', id: 'download', isNew: true },
  ] },
];

/** Ideas window: popover next to the light bulb; sheet from the bottom on mobile. Esc or clicking outside closes it. */
export function IdeasPopover({ onPick, onClose }: { onPick: (text: string) => void; onClose: () => void }) {
  const { t } = useTranslation('settings-ai');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <>
      <div aria-hidden className="fixed inset-0 z-40 bg-black/50 sm:bg-transparent" onClick={onClose} />
      <div
        role="dialog"
        aria-label={t('ideas.aria')}
        className="fixed inset-x-0 bottom-0 z-50 max-h-[75vh] overflow-y-auto rounded-t-2xl border border-border p-2.5 grid gap-0.5 shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-4 sm:top-12 sm:w-[440px] sm:max-w-[calc(100%-2rem)] sm:rounded-2xl"
        style={{ background: 'var(--menu-bg, var(--surface))' }}
      >
        {IDEAS.map((g, gi) => (
          <div key={g.group} className="grid gap-0.5">
            <h5 className="mx-2 mt-1.5 mb-0.5 text-[11px] uppercase tracking-wider c-sub">{t(`ideas.groups.${g.group}`)}</h5>
            {g.items.map((it, ii) => {
              const text = t(`ideas.items.${it.id}`);
              return (
              <button
                key={it.id}
                type="button"
                ref={gi === 0 && ii === 0 ? first : undefined}
                onClick={() => { onPick(text); onClose(); }}
                className="flex items-center gap-2.5 p-2 rounded-[10px] text-left text-[13.5px] hover:bg-surface-2 focus-visible:bg-surface-2"
              >
                <span aria-hidden className="ms text-[18px] text-[var(--accent)]">{it.icon}</span>
                <span>{text}{it.isNew && <span className="ml-1.5 align-[2px] text-[10.5px] font-bold text-[var(--accent)] bg-surface-2 rounded-md px-1.5 py-px">{t('ideas.new')}</span>}</span>
              </button>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
