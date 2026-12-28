import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser, Role, ThemeId } from '@vigiarr/shared';
import { api, ApiError } from '../../api';
import { ActivityFamily } from './ActivityFamily';
import { Button, Card, ErrorText, Field, errorText, useConfirm } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';

const THEME_IDS: ThemeId[] = ['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito'];

interface SessionInfo { id: string; userAgent: string | null; ip: string | null; lastSeenAt: number }

function UserSessions({ u }: { u: PublicUser }) {
  const { t } = useTranslation('settings-users');
  const f = useFormat();
  const qc = useQueryClient();
  const key = ['admin', 'users', u.id, 'sessions'];
  const list = useQuery({ queryKey: key, queryFn: () => api<SessionInfo[]>(`/admin/users/${u.id}/sessions`) });
  const close = useMutation({
    mutationFn: (id: string) => api(`/admin/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  if (list.data?.length === 0) return <p className="text-sm text-muted">{t('sessions.none')}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {list.data?.map((s) => (
        <li key={s.id} className="flex items-center gap-3 text-sm">
          <span className="flex-1 text-muted">{s.ip ?? '—'} · {s.userAgent ?? t('sessions.unknownDevice')} · {f.dateTime(s.lastSeenAt)}</span>
          <Button variant="ghost" size="sm" aria-label={t('sessions.closeAria', { who: s.ip ?? s.id.slice(0, 6) })} onClick={() => close.mutate(s.id)}>{t('sessions.close')}</Button>
        </li>
      ))}
    </ul>
  );
}

function UserRow({ u, me }: { u: PublicUser; me: PublicUser }) {
  const { t } = useTranslation(['settings-users', 'settings-appearance']);
  const themeLabel = (id: ThemeId) => t(`settings-appearance:themes.${id}.label`);
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string>();
  const [showSessions, setShowSessions] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    // If you change yourself (theme or role), it applies without reloading.
    if (u.id === me.id) qc.invalidateQueries({ queryKey: ['me'] });
  };
  const patch = useMutation({
    mutationFn: (p: Partial<Pick<PublicUser, 'role' | 'theme' | 'seerrUserId'>>) => api(`/admin/users/${u.id}`, { method: 'PATCH', json: p }),
    onSuccess: refresh,
    onError: (e: ApiError) => setMsg(e.code === 'last_admin' ? t('row.lastAdmin') : errorText(e.code)),
  });
  const [resettingPw, setResettingPw] = useState(false);
  const [newPw, setNewPw] = useState('');
  async function resetPassword(e: FormEvent) {
    e.preventDefault();
    if (!newPw) return;
    try {
      await api(`/admin/users/${u.id}/reset-password`, { method: 'POST', json: { password: newPw } });
      setMsg(t('row.passwordChanged'));
      setNewPw('');
      setResettingPw(false);
    } catch (err) {
      setMsg(errorText((err as ApiError).code));
    }
  }
  const { ask, dlg } = useConfirm();
  async function resetTotp() {
    await api(`/admin/users/${u.id}/reset-totp`, { method: 'POST' });
    setMsg(t('row.totpReset'));
    refresh();
  }
  function askResetTotp() {
    ask({ title: t('row.totpConfirm.title', { name: u.username }), message: t('row.totpConfirm.message'), confirmLabel: t('row.totpConfirm.confirm'), run: () => void resetTotp() });
  }
  const sel = 'h-9 rounded-lg bg-surface-2 border border-border px-2 text-sm';
  const [open, setOpen] = useState(false);
  const isAdminRole = u.role === 'admin';
  return (
    <section aria-label={u.username} className={`item rounded-2xl mb-1.5 ${open ? 'ring-2 ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : ''}`}>
      <div className="grid grid-cols-[38px_minmax(0,1fr)_auto] md:grid-cols-[38px_minmax(140px,1fr)_120px_190px_130px_40px] gap-3 items-center px-2.5 py-2">
        <span className="w-[38px] h-[38px] rounded-full grid place-items-center font-bold text-white" style={{ background: u.id === me.id ? 'var(--accent)' : '#8a90a2' }}>{u.username[0]?.toUpperCase()}</span>
        <div className="min-w-0">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="name-link c-name text-left">{u.username}</button>
          {u.id === me.id && <span className="c-sub"> {t('row.you')}</span>}
          <div className="c-sub md:hidden">{isAdminRole ? t('role.admin') : t('role.family')} · {themeLabel(u.theme)}</div>
        </div>
        <span className={`hidden md:inline-flex d-chip ${isAdminRole ? 'd-chip-run' : 'd-chip-ok'}`}>{isAdminRole ? t('role.admin') : t('role.family')}</span>
        <span className="hidden md:flex items-center gap-1.5 text-[12.5px] text-[var(--ink-2)] whitespace-nowrap">
          <span aria-hidden className="ms text-[16px]" style={{ color: u.totpEnabled ? 'var(--accent)' : 'var(--muted)' }}>{u.totpEnabled ? 'verified_user' : 'shield'}</span>
          {u.totpEnabled ? t('row.totpOn') : t('row.totpOff')}
        </span>
        <span className="hidden md:flex items-center gap-1.5 text-[12.5px] text-[var(--ink-2)] whitespace-nowrap"><span aria-hidden className="ms text-[16px]">palette</span>{themeLabel(u.theme)}</span>
        <button type="button" aria-label={open ? t('row.hide') : t('row.edit')} onClick={() => setOpen((o) => !o)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2 justify-self-end">
          <span aria-hidden className="ms text-[19px]">{open ? 'expand_less' : 'expand_more'}</span>
        </button>
      </div>
      {open && (
        <div className="px-3 pb-3 flex flex-col gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <label className="text-sm text-muted flex items-center gap-2">{t('row.role')}
              <select aria-label={t('row.roleAria', { name: u.username })} className={sel} value={u.role} onChange={(e) => patch.mutate({ role: e.target.value as Role })}>
                <option value="admin">{t('role.admin')}</option>
                <option value="family">{t('role.family')}</option>
              </select>
            </label>
            <label className="text-sm text-muted flex items-center gap-2">{t('row.theme')}
              <select aria-label={t('row.themeAria', { name: u.username })} className={sel} value={u.theme} onChange={(e) => patch.mutate({ theme: e.target.value as ThemeId })}>
                {THEME_IDS.map((id) => <option key={id} value={id}>{themeLabel(id)}</option>)}
              </select>
            </label>
            <label className="text-sm text-muted flex items-center gap-2">{t('row.seerrUser')}
              <input aria-label={t('row.seerrUserAria', { name: u.username })} type="number" min={1} className={`${sel} w-20`} defaultValue={u.seerrUserId ?? ''}
                onBlur={(e) => patch.mutate({ seerrUserId: e.target.value ? Number(e.target.value) : null })} />
            </label>
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            <Button variant="ghost" size="sm" onClick={() => setResettingPw((v) => !v)}>{t('row.resetPassword')}</Button>
            {isAdminRole && <Button variant="ghost" size="sm" onClick={askResetTotp}>{t('row.resetTotp')}</Button>}
            <Button variant="ghost" size="sm" aria-label={t('row.sessionsAria', { name: u.username })} onClick={() => setShowSessions((v) => !v)}>{t('row.sessions')}</Button>
            {msg && <span className="text-sm text-muted">{msg}</span>}
            {dlg}
          </div>
          {resettingPw && (
            <form onSubmit={resetPassword} className="flex items-end gap-2 flex-wrap rounded-xl bg-surface-2 border border-border p-3">
              <div className="flex-1 min-w-[200px]">
                <Field
                  label={t('row.newPasswordPrompt', { name: u.username })}
                  type="password"
                  minLength={10}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <Button size="sm" type="submit">{t('form.submit')}</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => { setResettingPw(false); setNewPw(''); }}>{t('row.hide')}</Button>
            </form>
          )}
          {showSessions && <UserSessions u={u} />}
        </div>
      )}
    </section>
  );
}

export function Users({ me }: { me: PublicUser }) {
  const { t } = useTranslation('settings-users');
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<PublicUser[]>('/admin/users') });
  const [form, setForm] = useState({ username: '', password: '', role: 'family' as Role });
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);
  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/users', { method: 'POST', json: form });
      setForm({ username: '', password: '', role: 'family' });
      setError(undefined);
      setAdding(false);
      qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    } catch (err) {
      const code = (err as ApiError).code;
      setError(code === 'username_taken' ? t('add.taken') : errorText(code));
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-4">
        <div className="flex items-center gap-2 mb-2">
          <b className="text-[15px]">{t('title')}</b>
          <span className="c-sub">{users.data?.length ?? ''}</span>
          <Button size="sm" className="ml-auto" onClick={() => setAdding((v) => !v)}><span aria-hidden className="ms text-[18px]">person_add</span>{t('add.button')}</Button>
        </div>
        {adding && (
          <form onSubmit={create} className="item rounded-2xl p-3 mb-2 grid gap-3 md:grid-cols-3">
            <Field label={t('add.username')} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
            <Field label={t('add.password')} type="password" minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
            <label className="flex flex-col gap-1.5 text-sm"><span className="text-muted">{t('row.role')}</span>
              <select className="h-11 rounded-xl bg-surface-2 border border-border px-3" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                <option value="family">{t('role.family')}</option>
                <option value="admin">{t('role.admin')}</option>
              </select>
            </label>
            <div className="md:col-span-3 flex items-center gap-3"><Button size="sm">{t('add.create')}</Button><ErrorText>{error}</ErrorText></div>
          </form>
        )}
        {users.data?.map((u) => <UserRow key={u.id} u={u} me={me} />)}
        <div className="s-next mt-2"><span aria-hidden className="ms">info</span><div className="text-[12px] text-[var(--ink-2)]">{t('note')}</div></div>
      </Card>
      <ActivityFamily />
    </div>
  );
}
