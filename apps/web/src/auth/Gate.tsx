import { useCallback, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { api, ApiError } from '../api';
import { useSetupStatus } from '../i18n/LanguageProvider';
import { useTheme } from '../theme/useTheme';
import { Setup } from '../pages/Setup';
import { Login } from '../pages/Login';
import { TotpSetup } from '../pages/TotpSetup';
import { TotpVerify } from '../pages/TotpVerify';

type Step = 'auto' | 'totp' | 'totp_setup';

function GateSpinner() {
  return (
    <div className="min-h-dvh grid place-items-center p-6 bg-bg text-ink">
      <span className="ms text-[30px] animate-spin text-[var(--selected-bg)]" aria-hidden="true">progress_activity</span>
    </div>
  );
}

/** Decides what to show: setup, login, two-factor or the app. */
export function Gate({ children }: { children: (user: PublicUser) => ReactNode }) {
  const { t } = useTranslation('auth');
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>('auto');
  const setup = useSetupStatus();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<PublicUser>('/me'), enabled: setup.data?.needsSetup === false, retry: false, staleTime: 10_000 });
  useTheme(me.data?.theme ?? 'auto');

  const done = useCallback(() => {
    setStep('auto');
    qc.invalidateQueries({ queryKey: ['setup'] });
    qc.invalidateQueries({ queryKey: ['me'] });
  }, [qc]);
  const afterLogin = useCallback(
    (next: string) => {
      qc.invalidateQueries({ queryKey: ['setup'] });
      if (next === 'done') done();
      else setStep(next as Step);
    },
    [done, qc],
  );
  const toVerify = useCallback(() => setStep('totp'), []);
  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    done();
  }, [done]);

  // The two-factor step takes precedence over the setup state (which may not have been refreshed yet).
  if (step === 'totp_setup') return <TotpSetup onDone={done} onAlreadyEnabled={toVerify} />;
  if (step === 'totp') return <TotpVerify onDone={done} onSetup={() => setStep('totp_setup')} onLogout={logout} />;
  if (setup.isLoading) return <GateSpinner />;
  if (setup.isError) {
    return (
      <div className="min-h-dvh grid place-items-center p-6 bg-bg text-ink">
        <div className="max-w-sm w-full rounded-2xl bg-surface border border-border p-6 flex flex-col items-center text-center gap-3">
          <span className="ms text-[32px] text-amber-400" aria-hidden="true">cloud_off</span>
          <p className="text-sm text-muted">{t('gate.serverError')}</p>
          <button
            type="button"
            onClick={() => setup.refetch()}
            className="h-9 px-4 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
          >
            {t('gate.retry')}
          </button>
        </div>
      </div>
    );
  }
  if (setup.data?.needsSetup) return <Setup onDone={afterLogin} />;
  // A closed session (here or on another device) takes precedence over any data left in the cache.
  const err = me.error as ApiError | null;
  if (err?.code === 'totp_required') return <TotpVerify onDone={done} onSetup={() => setStep('totp_setup')} onLogout={logout} />;
  if (err && err.status !== 401) {
    return (
      <div className="min-h-dvh grid place-items-center p-6 bg-bg text-ink">
        <div className="max-w-sm w-full rounded-2xl bg-surface border border-border p-6 flex flex-col items-center text-center gap-3">
          <span className="ms text-[32px] text-amber-400" aria-hidden="true">cloud_off</span>
          <p className="text-sm text-muted">{t('gate.sessionError')}</p>
          <button
            type="button"
            onClick={() => me.refetch()}
            className="h-9 px-4 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
          >
            {t('gate.retry')}
          </button>
        </div>
      </div>
    );
  }
  if (err && (err.status === 401 || !me.data)) return <Login onDone={afterLogin} />;
  if (me.data) return <>{children(me.data)}</>;
  return <GateSpinner />;
}
