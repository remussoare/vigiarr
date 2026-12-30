import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, Button, ErrorText, Field, errorText } from '../ui/kit';
import {
  getBrowserPasskeyAssertion,
  isWebAuthnSupported,
  type PasskeyLoginOptionsResponse,
} from '../lib/webauthn';

export function Login({ onDone }: { onDone: (next: string) => void }) {
  const { t } = useTranslation('auth');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const canPasskey = isWebAuthnSupported();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ next: string }>('/auth/login', { method: 'POST', json: { username, password } });
      onDone(r.next);
    } catch (err) {
      setError(errorText((err as ApiError).code));
    } finally {
      setBusy(false);
    }
  }

  async function loginWithPasskey() {
    setBusy(true);
    setError(undefined);
    try {
      const opts = await api<PasskeyLoginOptionsResponse>('/auth/passkey/options', {
        method: 'POST',
        json: username.trim() ? { username: username.trim() } : {},
      });
      const assertion = await getBrowserPasskeyAssertion(opts);
      const r = await api<{ next: string }>('/auth/passkey/verify', {
        method: 'POST',
        json: assertion,
      });
      onDone(r.next);
    } catch (err: any) {
      if (err instanceof ApiError) {
        setError(errorText(err.code));
      } else if (err?.name === 'NotAllowedError' || err?.message === 'passkey_cancelled') {
        setError(t('login.passkeyCancelled'));
      } else {
        setError(t('login.passkeyFailed'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t('login.title')}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('login.username')} autoComplete="username webauthn" value={username} onChange={(e) => setUsername(e.target.value)} required />
        <Field label={t('login.password')} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <ErrorText>{error}</ErrorText>
        <Button disabled={busy}>{t('login.submit')}</Button>
        {canPasskey && (
          <Button type="button" variant="ghost" disabled={busy} onClick={loginWithPasskey}>
            <span aria-hidden className="ms text-[18px]">passkey</span>
            {t('login.passkey')}
          </Button>
        )}
      </form>
    </AuthLayout>
  );
}
