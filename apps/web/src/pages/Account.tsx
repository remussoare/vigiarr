import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { PublicUser, ThemeId } from '@vigiarr/shared';
import { api, ApiError } from '../api';
import { Button, Card, ErrorText, Field, errorText } from '../ui/kit';
import { useFormat } from '../i18n/useFormat';
import { ThemePicker } from './settings/Appearance';

interface SessionInfo {
  id: string;
  current: boolean;
  userAgent: string | null;
  ip: string | null;
  lastSeenAt: number;
}

const device = (ua: string | null, t: TFunction) => {
  if (!ua) return t('device.unknown');
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : t('device.other');
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ');
};

export function Account({ user, onLoggedOut, embedded = false }: { user: PublicUser; onLoggedOut: () => void; embedded?: boolean }) {
  const { t } = useTranslation('account');
  const f = useFormat();
  const qc = useQueryClient();
  const self = useQuery({ queryKey: ['me'], queryFn: () => api<PublicUser>('/me'), initialData: user });
  const sessions = useQuery({ queryKey: ['account', 'sessions'], queryFn: () => api<SessionInfo[]>('/account/sessions') });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/account/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['account', 'sessions'] }),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api('/account/sessions', { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['account', 'sessions'] }),
  });
  const setTheme = useMutation({
    mutationFn: (theme: ThemeId) => api<{ theme: ThemeId }>('/account/theme', { method: 'PATCH', json: { theme } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setMsg({});
    if (confirmNext && next !== confirmNext) {
      setMsg({ err: t('password.mismatch') });
      return;
    }
    try {
      await api('/account/password', { method: 'POST', json: { current: cur, next } });
      setCur('');
      setNext('');
      setConfirmNext('');
      setMsg({ ok: t('password.changed') });
      qc.invalidateQueries({ queryKey: ['account', 'sessions'] });
    } catch (err) {
      setMsg({ err: errorText((err as ApiError).code) });
    }
  }
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    onLoggedOut();
  }

  const otherSessions = (sessions.data ?? []).filter((s) => !s.current);

  return (
    <section className="w-full max-w-4xl mx-auto flex flex-col gap-4">
      {!embedded && <h1 className="font-title text-2xl font-bold tracking-tight">{t('title')}</h1>}
      <Card className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex flex-col gap-1">
          <div className="mono-label">{user.role === 'admin' ? t('role.admin') : t('role.family')}</div>
          <div className="text-lg font-semibold">{user.username}</div>
          {user.role === 'admin' && <div className="text-sm text-muted">{t('twoFactor', { state: user.totpEnabled ? t('twoFactorOn') : t('twoFactorPending') })}</div>}
        </div>
        <Button variant="ghost" size="sm" onClick={logout}>
          <span aria-hidden className="ms text-[18px]">logout</span>
          {t('sessions.logoutHere')}
        </Button>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">{t('theme.title')}</h2>
        <ThemePicker label={t('theme.title')} value={self.data?.theme} onPick={(th) => setTheme.mutate(th)} />
      </Card>
      <Card>
        <h2 className="font-semibold mb-3">{t('password.title')}</h2>
        <form onSubmit={changePassword} className="grid gap-3 md:grid-cols-3">
          <Field label={t('password.current')} type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
          <Field label={t('password.new')} type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
          <Field label={t('password.confirm')} type="password" autoComplete="new-password" minLength={10} value={confirmNext} onChange={(e) => setConfirmNext(e.target.value)} required />
          <div className="md:col-span-3 flex items-center gap-3">
            <Button>{t('password.submit')}</Button>
            {msg.ok && <span className="text-sm text-ok">{msg.ok}</span>}
            <ErrorText>{msg.err}</ErrorText>
          </div>
        </form>
      </Card>
      <Card>
        <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
          <h2 className="font-semibold">{t('sessions.title')}</h2>
          {otherSessions.length > 0 && (
            <Button variant="ghost" size="sm" disabled={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
              {t('sessions.closeOthers')}
            </Button>
          )}
        </div>
        {sessions.isLoading && <p className="text-sm text-muted">{t('sessions.loading')}</p>}
        {sessions.isError && <ErrorText>{t('sessions.error')}</ErrorText>}
        <ul className="flex flex-col divide-y divide-[var(--border)]">
          {sessions.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5">
              <span className="ms text-muted text-[20px]">devices</span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">{device(s.userAgent, t)}{s.current && t('sessions.thisDevice')}</div>
                <div className="text-xs text-muted">{s.ip ?? '—'} · {t('sessions.lastSeen', { when: f.dateTime(s.lastSeenAt) })}</div>
              </div>
              {s.current ? (
                <Button variant="ghost" onClick={logout}>{t('sessions.logoutHere')}</Button>
              ) : (
                <Button variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(s.id)}>{t('sessions.close')}</Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
