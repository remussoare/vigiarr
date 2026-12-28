import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, Button, ErrorText, Field, errorText } from '../ui/kit';

export function TotpCodeForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('auth');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api('/auth/totp/verify', { method: 'POST', json: { code } });
      onDone();
    } catch (err) {
      setError(errorText((err as ApiError).code));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field label={t('totp.code')} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy}>{t('totp.submit')}</Button>
    </form>
  );
}

export function TotpVerify({ onDone, onSetup, onLogout }: { onDone: () => void; onSetup: () => void; onLogout: () => void }) {
  const { t } = useTranslation('auth');
  return (
    <AuthLayout title={t('totp.verify.title')}>
      <p className="text-sm text-muted">{t('totp.verify.prompt')}</p>
      <TotpCodeForm onDone={onDone} />
      <div className="flex justify-between text-sm">
        <button type="button" className="text-muted underline" onClick={onSetup}>{t('totp.verify.notConfigured')}</button>
        <button type="button" className="text-muted underline" onClick={onLogout}>{t('totp.verify.logout')}</button>
      </div>
    </AuthLayout>
  );
}
