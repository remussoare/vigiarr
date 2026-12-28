import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, ErrorText, errorText } from '../ui/kit';
import { TotpCodeForm } from './TotpVerify';

export function TotpSetup({ onDone, onAlreadyEnabled }: { onDone: () => void; onAlreadyEnabled: () => void }) {
  const { t } = useTranslation('auth');
  const [qr, setQr] = useState<{ otpauthUrl: string; qrDataUrl: string }>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api<{ otpauthUrl: string; qrDataUrl: string }>('/auth/totp/setup', { method: 'POST' })
      .then(setQr)
      .catch((err: ApiError) => (err.status === 409 ? onAlreadyEnabled() : setError(errorText(err.code))));
  }, [onAlreadyEnabled]);
  const secret = qr ? new URL(qr.otpauthUrl).searchParams.get('secret') : undefined;
  return (
    <AuthLayout title={t('totp.setup.title')}>
      <ErrorText>{error}</ErrorText>
      {!qr && !error && (
        <div className="flex justify-center py-6">
          <span className="ms text-[26px] animate-spin text-[var(--selected-bg)]" aria-hidden="true">progress_activity</span>
        </div>
      )}
      {qr && (
        <>
          <p className="text-sm text-muted">{t('totp.setup.scan')}</p>
          <img src={qr.qrDataUrl} alt={t('totp.setup.qrAlt')} className="w-48 h-48 self-center rounded-xl bg-white p-2" />
          {secret && (
            <div className="flex items-center justify-center gap-2 flex-wrap">
              <p className="mono-label text-center break-all">{secret}</p>
              <button
                type="button"
                className="text-xs px-2.5 py-1 rounded-full bg-surface-2 border border-border text-muted hover:text-ink"
                onClick={() => {
                  void navigator.clipboard?.writeText(secret).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  });
                }}
              >
                {copied ? t('totp.setup.copied') : t('totp.setup.copy')}
              </button>
            </div>
          )}
          <TotpCodeForm onDone={onDone} />
        </>
      )}
    </AuthLayout>
  );
}
