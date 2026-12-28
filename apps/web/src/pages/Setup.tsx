import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, Button, ErrorText, Field, errorText } from '../ui/kit';

export function Setup({ onDone }: { onDone: (next: string) => void }) {
  const { t } = useTranslation('auth');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (confirm && password !== confirm) {
      setError(t('setup.passwordMismatch'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api('/setup', { method: 'POST', json: { username, password } });
      const r = await api<{ next: string }>('/auth/login', { method: 'POST', json: { username, password } });
      onDone(r.next);
    } catch (err) {
      setError(errorText((err as ApiError).code));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title={t('setup.title')}>
      <p className="text-sm text-muted">{t('setup.intro')}</p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('setup.username')} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        <Field label={t('setup.password')} type="password" autoComplete="new-password" minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} required />
        <p className="text-xs text-muted -mt-2">{t('setup.passwordHint')}</p>
        <Field label={t('setup.confirmPassword')} type="password" autoComplete="new-password" minLength={10} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <Button disabled={busy}>{t('setup.submit')}</Button>
      </form>
    </AuthLayout>
  );
}
