import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, Button, ErrorText, Field, errorText } from '../ui/kit';

export function Login({ onDone }: { onDone: (next: string) => void }) {
  const { t } = useTranslation('auth');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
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
  return (
    <AuthLayout title={t('login.title')}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('login.username')} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        <Field label={t('login.password')} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <ErrorText>{error}</ErrorText>
        <Button disabled={busy}>{t('login.submit')}</Button>
      </form>
    </AuthLayout>
  );
}
