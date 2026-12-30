import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { AuthLayout, Button, ErrorText, Field, errorText } from '../ui/kit';

interface InviteInfo {
  valid: boolean;
  role: 'admin' | 'family';
  expiresAt: number;
}

export function InviteAcceptPage() {
  const { token = '' } = useParams<{ token: string }>();
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const qc = useQueryClient();

  const check = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api<InviteInfo>(`/auth/invite/${encodeURIComponent(token)}`),
    enabled: !!token,
    retry: false,
  });

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (password !== confirm) {
      setError(t('setup.passwordMismatch'));
      return;
    }
    setBusy(true);
    try {
      await api(`/auth/invite/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        json: { username, password },
      });
      await qc.invalidateQueries();
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText((err as ApiError).code));
    } finally {
      setBusy(false);
    }
  }

  if (check.isLoading) {
    return (
      <AuthLayout title={t('invite.title')}>
        <p className="text-sm text-muted">{t('invite.checking')}</p>
      </AuthLayout>
    );
  }

  if (check.isError || !check.data?.valid) {
    const code = (check.error as ApiError | null)?.code;
    return (
      <AuthLayout title={t('invite.invalidTitle')}>
        <p className="text-sm text-muted">{errorText(code) ?? t('invite.invalidText')}</p>
        <Link to="/" className="kit-btn kit-btn-pri inline-flex items-center justify-center h-11 px-5 rounded-full font-semibold bg-selected-bg text-selected-ink">
          {t('invite.goHome')}
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={t('invite.title')}>
      <p className="text-sm text-muted">
        {t('invite.intro', { role: check.data.role === 'admin' ? t('invite.roleAdmin') : t('invite.roleFamily') })}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('setup.username')} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        <Field label={t('setup.password')} type="password" autoComplete="new-password" minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} required />
        <p className="text-xs text-muted -mt-1">{t('setup.passwordHint')}</p>
        <Field label={t('setup.confirmPassword')} type="password" autoComplete="new-password" minLength={10} value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        <ErrorText>{error}</ErrorText>
        <Button disabled={busy}>{t('invite.submit')}</Button>
      </form>
    </AuthLayout>
  );
}
