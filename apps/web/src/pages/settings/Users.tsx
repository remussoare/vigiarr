import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser, Role, SeerrUser, ThemeId, UserModule, UserPermissions } from '@vigiarr/shared';
import { USER_MODULES } from '@vigiarr/shared';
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

interface ZoneOpt { id: string; name: string }
interface CameraOpt { id: string; name: string }

function FamilyPermissionsEditor({
  u,
  zones,
  cameras,
  onSave,
  saving,
}: {
  u: PublicUser;
  zones: ZoneOpt[];
  cameras: CameraOpt[];
  onSave: (permissions: UserPermissions | null) => void;
  saving: boolean;
}) {
  const { t } = useTranslation('settings-users');
  const perms = u.permissions ?? {};
  const activeModules = new Set<UserModule>(perms.modules ?? USER_MODULES);
  const canControlDocker = perms.canControlDocker !== false;
  const canManageDownloads = perms.canManageDownloads !== false;
  const allowedZones = perms.allowedZones ?? null;
  const allowedCameras = perms.allowedCameras ?? null;

  const update = (next: UserPermissions) => onSave(next);

  const toggleModule = (mod: UserModule) => {
    const next = new Set(activeModules);
    if (next.has(mod)) next.delete(mod);
    else next.add(mod);
    update({ ...perms, modules: [...next] });
  };

  const toggleZone = (id: string) => {
    const cur = new Set(allowedZones ?? zones.map((z) => z.id));
    if (cur.has(id)) cur.delete(id);
    else cur.add(id);
    update({ ...perms, allowedZones: cur.size === zones.length ? null : [...cur] });
  };

  const toggleCamera = (id: string) => {
    const cur = new Set(allowedCameras ?? cameras.map((c) => c.id));
    if (cur.has(id)) cur.delete(id);
    else cur.add(id);
    update({ ...perms, allowedCameras: cur.size === cameras.length ? null : [...cur] });
  };

  return (
    <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col gap-2.5 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <b className="text-[13px] text-ink">{t('row.permissions.title')}</b>
          <p className="text-muted mt-0.5">{t('row.permissions.hint')}</p>
        </div>
        {u.permissions != null && (
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => onSave(null)}>
            {t('row.permissions.reset')}
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-muted font-medium">{t('row.permissions.modules')}</span>
        <div className="flex items-center gap-2 flex-wrap">
          {USER_MODULES.map((mod) => (
            <label key={mod} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface border border-border cursor-pointer">
              <input
                type="checkbox"
                checked={activeModules.has(mod)}
                disabled={saving}
                onChange={() => toggleModule(mod)}
              />
              <span>{t(`row.permissions.mod.${mod}`)}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-4 flex-wrap">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={canControlDocker}
            disabled={saving}
            onChange={(e) => update({ ...perms, canControlDocker: e.target.checked })}
          />
          <span>{t('row.permissions.canControlDocker')}</span>
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={canManageDownloads}
            disabled={saving}
            onChange={(e) => update({ ...perms, canManageDownloads: e.target.checked })}
          />
          <span>{t('row.permissions.canManageDownloads')}</span>
        </label>
      </div>

      {zones.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="text-muted font-medium">{t('row.permissions.zones')}</span>
            {allowedZones !== null && (
              <button type="button" className="text-[var(--accent)] hover:underline cursor-pointer" onClick={() => update({ ...perms, allowedZones: null })}>
                {t('row.permissions.allZones')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {zones.map((z) => {
              const checked = allowedZones === null || allowedZones.includes(z.id);
              return (
                <label key={z.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-surface border border-border cursor-pointer">
                  <input type="checkbox" checked={checked} disabled={saving} onChange={() => toggleZone(z.id)} />
                  <span>{z.name}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {cameras.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="text-muted font-medium">{t('row.permissions.cameras')}</span>
            {allowedCameras !== null && (
              <button type="button" className="text-[var(--accent)] hover:underline cursor-pointer" onClick={() => update({ ...perms, allowedCameras: null })}>
                {t('row.permissions.allCameras')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {cameras.map((c) => {
              const checked = allowedCameras === null || allowedCameras.includes(c.id);
              return (
                <label key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-surface border border-border cursor-pointer">
                  <input type="checkbox" checked={checked} disabled={saving} onChange={() => toggleCamera(c.id)} />
                  <span>{c.name}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function UserRow({
  u,
  me,
  seerrUsers,
  zones,
  cameras,
}: {
  u: PublicUser;
  me: PublicUser;
  seerrUsers: SeerrUser[];
  zones: ZoneOpt[];
  cameras: CameraOpt[];
}) {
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
    mutationFn: (p: Partial<Pick<PublicUser, 'role' | 'theme' | 'seerrUserId' | 'permissions'>>) => api(`/admin/users/${u.id}`, { method: 'PATCH', json: p }),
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
              {seerrUsers.length > 0 ? (
                <select
                  aria-label={t('row.seerrUserAria', { name: u.username })}
                  className={sel}
                  value={u.seerrUserId != null ? String(u.seerrUserId) : ''}
                  onChange={(e) => patch.mutate({ seerrUserId: e.target.value ? Number(e.target.value) : null })}
                >
                  <option value="">{t('row.seerrUserNone')}</option>
                  {u.seerrUserId != null && !seerrUsers.some((su) => su.id === u.seerrUserId) && (
                    <option value={String(u.seerrUserId)}>#{u.seerrUserId}</option>
                  )}
                  {seerrUsers.map((su) => (
                    <option key={su.id} value={String(su.id)}>
                      {su.displayName} (#{su.id})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={t('row.seerrUserAria', { name: u.username })}
                  type="number"
                  min={1}
                  className={`${sel} w-20`}
                  defaultValue={u.seerrUserId ?? ''}
                  onBlur={(e) => patch.mutate({ seerrUserId: e.target.value ? Number(e.target.value) : null })}
                />
              )}
            </label>
          </div>
          {!isAdminRole && (
            <FamilyPermissionsEditor
              u={u}
              zones={zones}
              cameras={cameras}
              saving={patch.isPending}
              onSave={(permissions) => {
                patch.mutate({ permissions }, { onSuccess: () => setMsg(t('row.permissions.saved')) });
              }}
            />
          )}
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

interface InviteRow {
  id: string;
  role: Role;
  seerrUserId: number | null;
  expiresAt: number;
  usedAt: number | null;
  createdAt: number;
  status: 'active' | 'used' | 'expired';
}

interface CreatedInvite extends InviteRow {
  inviteUrl: string;
  token: string;
  qrDataUrl: string;
}

export function Users({ me }: { me: PublicUser }) {
  const { t } = useTranslation('settings-users');
  const f = useFormat();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<PublicUser[]>('/admin/users') });
  const invites = useQuery({
    queryKey: ['admin', 'users', 'invites'],
    queryFn: () => api<InviteRow[]>('/admin/users/invites').catch(() => [] as InviteRow[]),
  });
  const seerrUsersQuery = useQuery({
    queryKey: ['admin', 'seerr-users'],
    queryFn: () =>
      api<{ connected: boolean; users: SeerrUser[] }>('/admin/users/seerr-users').catch(() => ({
        connected: false,
        users: [],
      })),
    staleTime: 60_000,
  });
  const seerrUsers = seerrUsersQuery.data?.users ?? [];
  const zonesQ = useQuery({
    queryKey: ['admin', 'casa', 'zones'],
    queryFn: () => api<{ zones: Array<{ id: string; name: string; hidden?: boolean; mergedInto?: string | null }> }>('/admin/casa/zones').catch(() => ({ zones: [] })),
    staleTime: 60_000,
  });
  const devicesQ = useQuery({
    queryKey: ['admin', 'casa', 'devices'],
    queryFn: () => api<{ devices: Array<{ id: string; name: string; kind: string | null; visible?: boolean }> }>('/admin/casa/devices').catch(() => ({ devices: [] })),
    staleTime: 60_000,
  });
  const zoneOpts: ZoneOpt[] = (zonesQ.data?.zones ?? []).filter((z) => !z.hidden && !z.mergedInto).map((z) => ({ id: z.id, name: z.name }));
  const cameraOpts: CameraOpt[] = (devicesQ.data?.devices ?? []).filter((d) => d.kind === 'camera' && d.visible !== false).map((d) => ({ id: d.id, name: d.name }));
  const [form, setForm] = useState({ username: '', password: '', role: 'family' as Role });
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);

  const [inviting, setInviting] = useState(false);
  const [inviteRole, setInviteRole] = useState<Role>('family');
  const [inviteSeerrId, setInviteSeerrId] = useState<string>('');
  const [inviteHours, setInviteHours] = useState<number>(48);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvite | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteErr, setInviteErr] = useState<string>();

  const createInviteMut = useMutation({
    mutationFn: () =>
      api<CreatedInvite>('/admin/users/invites', {
        method: 'POST',
        json: {
          role: inviteRole,
          seerrUserId: inviteSeerrId ? Number(inviteSeerrId) : null,
          expiresInHours: inviteHours,
        },
      }),
    onSuccess: (res) => {
      setCreatedInvite(res);
      setInviteCopied(false);
      setInviteErr(undefined);
      qc.invalidateQueries({ queryKey: ['admin', 'users', 'invites'] });
    },
    onError: (e: ApiError) => setInviteErr(errorText(e.code)),
  });

  const revokeInviteMut = useMutation({
    mutationFn: (id: string) => api(`/admin/users/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: (_, id) => {
      if (createdInvite?.id === id) setCreatedInvite(null);
      qc.invalidateQueries({ queryKey: ['admin', 'users', 'invites'] });
    },
  });

  async function copyInviteUrl() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.inviteUrl);
      setInviteCopied(true);
    } catch {
      setInviteCopied(false);
    }
  }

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

  const activeInvites = (invites.data ?? []).filter((i) => i.status === 'active');

  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-4">
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <b className="text-[15px]">{t('title')}</b>
          <span className="c-sub">{users.data?.length ?? ''}</span>
          <div className="ml-auto flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setInviting((v) => !v);
                setAdding(false);
              }}
            >
              <span aria-hidden className="ms text-[18px]">qr_code_2</span>
              {t('invites.button')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setAdding((v) => !v);
                setInviting(false);
              }}
            >
              <span aria-hidden className="ms text-[18px]">person_add</span>
              {t('add.button')}
            </Button>
          </div>
        </div>
        {inviting && (
          <div className="item rounded-2xl p-4 mb-3 flex flex-col gap-3">
            <div className="text-sm font-semibold">{t('invites.title')}</div>
            <p className="text-xs text-muted">{t('invites.hint')}</p>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="text-muted">{t('row.role')}</span>
                <select className="h-10 rounded-xl bg-surface-2 border border-border px-3" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
                  <option value="family">{t('role.family')}</option>
                  <option value="admin">{t('role.admin')}</option>
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="text-muted">{t('invites.expires')}</span>
                <select className="h-10 rounded-xl bg-surface-2 border border-border px-3" value={inviteHours} onChange={(e) => setInviteHours(Number(e.target.value))}>
                  <option value={24}>{t('invites.h24')}</option>
                  <option value={48}>{t('invites.h48')}</option>
                  <option value={168}>{t('invites.d7')}</option>
                </select>
              </label>
              {seerrUsers.length > 0 && (
                <label className="flex flex-col gap-1.5 text-sm">
                  <span className="text-muted">{t('row.seerrUser')}</span>
                  <select className="h-10 rounded-xl bg-surface-2 border border-border px-3" value={inviteSeerrId} onChange={(e) => setInviteSeerrId(e.target.value)}>
                    <option value="">{t('row.seerrUserNone')}</option>
                    {seerrUsers.map((su) => (
                      <option key={su.id} value={String(su.id)}>
                        {su.displayName} (#{su.id})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" type="button" disabled={createInviteMut.isPending} onClick={() => createInviteMut.mutate()}>
                <span aria-hidden className="ms text-[17px]">qr_code</span>
                {t('invites.generate')}
              </Button>
              <ErrorText>{inviteErr}</ErrorText>
            </div>
            {createdInvite && (
              <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col sm:flex-row items-center gap-4">
                <img src={createdInvite.qrDataUrl} alt={t('invites.qrAlt')} className="w-40 h-40 rounded-lg bg-white p-1.5 shrink-0" />
                <div className="flex flex-col gap-2 min-w-0 flex-1 w-full">
                  <div className="text-xs text-muted">{t('invites.scanHint')}</div>
                  <code className="text-xs bg-surface border border-border rounded-lg px-2.5 py-2 break-all select-all">
                    {createdInvite.inviteUrl}
                  </code>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Button size="sm" variant="ghost" type="button" onClick={copyInviteUrl}>
                      <span aria-hidden className="ms text-[16px]">content_copy</span>
                      {inviteCopied ? t('invites.copied') : t('invites.copy')}
                    </Button>
                    <span className="text-xs text-muted">
                      {t('invites.validUntil', { when: f.dateTime(createdInvite.expiresAt) })}
                    </span>
                  </div>
                </div>
              </div>
            )}
            {activeInvites.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-2 border-t border-border">
                <div className="text-xs font-medium text-muted">{t('invites.activeList')}</div>
                <ul className="flex flex-col gap-1">
                  {activeInvites.map((inv) => (
                    <li key={inv.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted">
                        {inv.role === 'admin' ? t('role.admin') : t('role.family')} · {t('invites.validUntil', { when: f.dateTime(inv.expiresAt) })}
                      </span>
                      <Button size="sm" variant="ghost" disabled={revokeInviteMut.isPending} onClick={() => revokeInviteMut.mutate(inv.id)}>
                        {t('invites.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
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
        {users.data?.map((u) => <UserRow key={u.id} u={u} me={me} seerrUsers={seerrUsers} zones={zoneOpts} cameras={cameraOpts} />)}
        <div className="s-next mt-2"><span aria-hidden className="ms">info</span><div className="text-[12px] text-[var(--ink-2)]">{t('note')}</div></div>
      </Card>
      <ActivityFamily />
    </div>
  );
}
