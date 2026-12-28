import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`bg-surface border border-border rounded-card p-5 ${className}`}>{children}</div>;
}

export function Field({ label, type, className = '', ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const { t } = useTranslation('ui');
  const [reveal, setReveal] = useState(false);
  const isPassword = type === 'password';
  const inputType = isPassword && reveal ? 'text' : type;
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <div className="relative flex items-center">
        <input
          {...props}
          type={inputType}
          className={`h-11 w-full rounded-xl bg-surface-2 border border-border px-3 ${isPassword ? 'pr-10' : ''} text-ink outline-none focus:ring-2 focus:ring-[var(--selected-bg)] ${className}`}
        />
        {isPassword && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setReveal((v) => !v)}
            aria-label={reveal ? t('password.hide') : t('password.show')}
            className="ms absolute right-2.5 w-7 h-7 rounded-lg grid place-items-center text-[19px] text-muted hover:text-ink transition-colors"
          >
            {reveal ? 'visibility_off' : 'visibility'}
          </button>
        )}
      </div>
    </label>
  );
}

/** Unified toggle switch using theme accent (`--selected-bg`). */
export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  id,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
        checked ? 'bg-[var(--selected-bg)]' : 'bg-surface-2 border border-border'
      }`}
    >
      <span
        aria-hidden
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function Button({ variant = 'primary', size, className = '', ...props }: { variant?: 'primary' | 'ghost'; size?: 'sm' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const v = variant === 'primary' ? 'bg-selected-bg text-selected-ink' : 'bg-surface-2 text-ink';
  const sz = size === 'sm' ? 'h-9 px-4 text-sm' : 'h-11 px-5';
  return <button {...props} className={`kit-btn ${variant === 'primary' ? 'kit-btn-pri' : ''} inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${sz} rounded-full font-semibold disabled:opacity-50 ${v} ${className}`} />;
}

export function ErrorText({ children }: { children?: ReactNode }) {
  return children ? <p role="alert" className="text-sm text-error">{children}</p> : null;
}

export interface ConfirmAsk {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  run: () => void;
}

/** Ask before an action: centered popup (instead of the browser's confirm()). */
export function ConfirmDialog({ title, message, confirmLabel, danger = false, onConfirm, onClose }: {
  title: string; message?: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  const { t } = useTranslation('ui');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-md min-w-0 flex flex-col gap-3 shadow-xl" style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}>
        <h3 className="font-semibold text-lg break-words [overflow-wrap:anywhere] text-ink">{title}</h3>
        {message && <div className="text-sm text-muted break-words [overflow-wrap:anywhere]">{message}</div>}
        <div className="flex gap-2 justify-end mt-1">
          <button type="button" className="kit-btn h-9 px-4 rounded-full bg-surface-2 text-ink text-sm font-semibold transition-opacity" onClick={onClose}>{t('confirm.cancel')}</button>
          <button
            type="button"
            autoFocus
            onClick={onConfirm}
            className={`kit-btn ${danger ? '' : 'kit-btn-pri'} h-9 px-4 rounded-full font-semibold text-sm transition-opacity`}
            style={danger ? { background: 'var(--error)', color: '#ffffff' } : { background: 'var(--selected-bg)', color: 'var(--selected-ink)' }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * State for asking confirmation with a popup: `ask({...})` opens it; `dlg` is rendered wherever appropriate.
 * It goes in a portal to `body` so that no `backdrop-filter` or `transform` on an ancestor
 * clips the backdrop to its box (otherwise clicking outside would not close it).
 */
export function useConfirm(): { ask: (a: ConfirmAsk) => void; dlg: ReactNode } {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const dlg = ask && typeof document !== 'undefined' && createPortal(
    <ConfirmDialog title={ask.title} message={ask.message} confirmLabel={ask.confirmLabel} danger={ask.danger}
      onConfirm={() => { const a = ask; setAsk(null); a.run(); }} onClose={() => setAsk(null)} />,
    document.body,
  );
  return { ask: setAsk, dlg };
}

export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="dots min-h-screen grid place-items-center p-4">
      <Card className="w-full max-w-sm flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <img src="/vigiarr.png" alt="Vigiarr" className="w-9 h-9 object-contain drop-shadow-[0_0_12px_rgba(0,242,254,0.35)]" />
          <div className="mono-label tracking-widest text-base font-bold text-ink">Vigiarr</div>
        </div>
        <h1 className="font-title text-3xl">{title}</h1>
        {children}
      </Card>
    </div>
  );
}

/** Text for an API error code (namespace `common`, keys `errors.<code>`). Translated when called. */
export const errorText = (code?: string) => (code ? (i18n.exists(`common:errors.${code}`) ? i18n.t(`common:errors.${code}`) : i18n.t('common:errors.unknown', { code })) : undefined);
