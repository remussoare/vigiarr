import { Link, useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { api } from '../api';
import { Card } from '../ui/kit';
import { useAvisosCount } from './avisos/useAvisos';
import { useActivityRunning } from '../activity/useActivity';
import type { ShellContext } from '../layout/Shell';
import { useFeatures } from '../ui/features';
import { NavIcon } from '../ui/DockerIcon';
import { prefetchRoute, prefetchRouteData } from '../routes-preload';

function Item({
  to,
  icon,
  label,
  note,
  badge,
  isAdmin = false,
}: {
  to: string;
  icon: string;
  label: string;
  note: string;
  badge?: ReactNode;
  isAdmin?: boolean;
}) {
  const qc = useQueryClient();
  const warm = () => {
    prefetchRoute(to);
    prefetchRouteData(qc, to, isAdmin);
  };
  return (
    <Link to={to} onMouseEnter={warm} onFocus={warm} onTouchStart={warm} className="flex items-center gap-3 py-3">
      <NavIcon icon={icon} className="w-10 h-10 rounded-xl bg-surface-2 text-muted text-[20px]" />
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2 font-semibold">
          {label}
          {badge}
        </span>
        <span className="block text-xs text-muted truncate">{note}</span>
      </span>
      <span className="ms text-muted">chevron_right</span>
    </Link>
  );
}

const ITEM_CLS = 'flex items-center gap-3 py-3 w-full text-left';

/** "More" row that does something instead of going to another page (same shape as `Item`). */
function ActionItem({ onClick, icon, label, note, badge }: { onClick: () => void; icon: string; label: string; note: string; badge?: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={ITEM_CLS}>
      <span aria-hidden className="ms w-10 h-10 rounded-xl bg-surface-2 text-muted text-[20px]">{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2 font-semibold">
          {label}
          {badge}
        </span>
        <span className="block text-xs text-muted truncate">{note}</span>
      </span>
      <span aria-hidden className="ms text-muted">chevron_right</span>
    </button>
  );
}

/** "More" row that expands several related links (accordion). */
function Group({ icon, label, note, children }: { icon: string; label: string; note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={ITEM_CLS}>
        <span aria-hidden className="ms w-10 h-10 rounded-xl bg-surface-2 text-muted text-[20px]">{icon}</span>
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-2 font-semibold">{label}</span>
          <span className="block text-xs text-muted truncate">{note}</span>
        </span>
        <span aria-hidden className={`ms text-muted transition-transform ${open ? 'rotate-180' : ''}`}>expand_more</span>
      </button>
      <div className={`ml-5 pl-3 mb-2 border-l border-[var(--border)] divide-y divide-[var(--border)] ${open ? '' : 'hidden'}`}>{children}</div>
    </div>
  );
}

/** "More" on mobile: Server, Docker, Alerts, Home by type, account, settings (admin) and sign out. */
export function More({ user, onLoggedOut }: { user: PublicUser; onLoggedOut: () => void }) {
  const { t } = useTranslation('more');
  const { data: count } = useAvisosCount();
  const shell = useOutletContext<ShellContext | undefined>();
  const running = useActivityRunning();
  const features = useFeatures();
  const allowedMods = user.role !== 'admin' && user.permissions?.modules ? new Set(user.permissions.modules) : null;
  const show = (f: 'docker' | 'servidor' | 'casa') => (!features || features[f]) && (!allowedMods || allowedMods.has(f));
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    onLoggedOut();
  }

  const avisosBadge = count && count.total > 0 ? (
    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
      count.criticos > 0
        ? 'bg-red-500/20 text-red-500'
        : count.graves > 0
        ? 'bg-orange-500/20 text-orange-500'
        : 'bg-amber-500/20 text-amber-500'
    }`}>
      {count.total}
    </span>
  ) : null;

  return (
    <section className="max-w-xl flex flex-col gap-4">
      <h1 className="page-title font-title text-2xl font-bold tracking-tight">{t('title')}</h1>
      <Card className="py-1 divide-y divide-[var(--border)]">
        {show('servidor') && <Item to="/servidor" icon="dns" label={t('server.label')} note={t('server.note')} isAdmin={user.role === 'admin'} />}
        {show('docker') && <Item to="/docker/contenedores" icon="docker" label={t('docker.label')} note={t('docker.note')} isAdmin={user.role === 'admin'} />}
        <Item
          to="/avisos"
          icon="notifications"
          label={t('alerts.label')}
          note={t('alerts.note')}
          badge={avisosBadge}
        />
        {shell?.openActivity && (
          <ActionItem
            onClick={shell.openActivity}
            icon="vital_signs"
            label={t('activity.label')}
            note={t('activity.note')}
            badge={running ? <span data-testid="actividad-en-curso" className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold text-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_14%,transparent)]"><span aria-hidden className="w-2 h-2 rounded-full bg-[var(--selected-bg)]" />{t('activity.running')}</span> : null}
          />
        )}
        {show('casa') && <Group icon="home_app_logo" label={t('home.label')} note={t('home.note')}>
          <Item to="/casa/luces" icon="lightbulb" label={t('home.lights.label')} note={t('home.lights.note')} />
          <Item to="/casa/persianas" icon="blinds" label={t('home.blinds.label')} note={t('home.blinds.note')} />
          <Item to="/casa/clima" icon="device_thermostat" label={t('home.climate.label')} note={t('home.climate.note')} />
          <Item to="/casa/seguridad" icon="shield" label={t('home.security.label')} note={t('home.security.note')} />
          <Item to="/casa/detecciones" icon="video_library" label={t('home.detections.label')} note={t('home.detections.note')} />
        </Group>}
        <Item to="/cuenta" icon="person" label={t('account.label')} note={t('account.note')} />
        {user.role === 'admin' && <Item to="/ajustes" icon="settings" label={t('settings.label')} note={t('settings.note')} />}
      </Card>
      <button type="button" onClick={logout} className="h-12 rounded-full bg-surface border border-border font-semibold">{t('logout')}</button>
    </section>
  );
}
