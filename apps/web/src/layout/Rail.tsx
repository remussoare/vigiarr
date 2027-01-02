import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { visibleItems } from './nav';
import { useFeatures } from '../ui/features';
import { useUiDefaults } from '../ui/uiDefaults';
import { useActivityRunning } from '../activity/useActivity';
import { useAvisosCount } from '../pages/avisos/useAvisos';
import { DockerIcon, NavIcon } from '../ui/DockerIcon';
import { prefetchRoute, prefetchRouteData } from '../routes-preload';

const KEY = 'vigiarr.menu.desplegado';
/** What this person chose in this browser (null if they never touched it). */
const readOpen = (): boolean | null => {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? null : v === '1';
  } catch {
    return null;
  }
};

/**
 * Side menu (web). Collapsed: icon column. Expanded: names, greeting and the sub-sections of the current section.
 */
export function Rail({ user, onOpenActivity }: { user: PublicUser; onOpenActivity?: () => void }) {
  const { t } = useTranslation('nav');
  const qc = useQueryClient();
  const isAdmin = user.role === 'admin';
  const warmNav = (path: string) => {
    prefetchRoute(path);
    prefetchRouteData(qc, path, isAdmin);
  };
  const items = visibleItems(isAdmin, 'rail', useFeatures(), user.permissions);
  const { pathname } = useLocation();
  const defaults = useUiDefaults();
  const running = useActivityRunning();
  const { data: avisosCount } = useAvisosCount();
  const [stored, setStored] = useState(readOpen);
  // If they never touched it: what the admin chose for new users (collapsed by default).
  const open = stored ?? (defaults ? defaults.defaultMenu === 'abierto' : false);
  const toggle = () => {
    const next = !open;
    setStored(next);
    try {
      localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
      /* this visit only */
    }
  };
  // With the menu expanded, the sub-sections are already in it: the page can hide its tabs (Glass theme).
  useEffect(() => {
    document.documentElement.dataset.menu = open ? 'abierto' : 'plegado';
  }, [open]);
  const initial = user.username.slice(0, 1).toUpperCase();
  const iconCls = ({ isActive }: { isActive: boolean }) =>
    `relative ms w-11 h-11 rounded-full text-[25px] transition-colors ${isActive ? 'nav-active bg-selected-bg text-selected-ink' : 'text-muted hover:text-ink'}`;
  const rowCls = ({ isActive }: { isActive: boolean }) =>
    `c-mi flex items-center gap-2.5 h-10 px-3 rounded-[13px] transition-colors ${isActive ? 'nav-active bg-selected-bg !text-selected-ink font-semibold' : 'hover:bg-surface-2'}`;
  const isSection = (path: string) => (path === '/' ? pathname === '/' : pathname.startsWith(path));
  // "Home" group: collapsed by default (open if you are on one of its pages); if you collapse or expand it yourself, that is remembered.
  const inCasa = items.some((i) => i.group === 'tipo' && isSection(i.path));
  const [casaPref, setCasaPref] = useState<boolean | null>(() => {
    try {
      const v = localStorage.getItem('vigiarr.menu.casa');
      return v === '1' ? true : v === '0' ? false : null;
    } catch {
      return null;
    }
  });
  const casaOpen = casaPref ?? inCasa;
  const toggleCasa = () => {
    const next = !casaOpen;
    setCasaPref(next);
    try {
      localStorage.setItem('vigiarr.menu.casa', next ? '1' : '0');
    } catch {
      /* this visit only */
    }
  };
  const current = items.find((i) => i.path !== '/' && pathname.startsWith(i.path));

  if (!open) {
    const main = items.filter((i) => i.id !== 'inicio' && i.id !== 'ajustes' && i.id !== 'avisos' && !i.group);
    const byType = items.filter((i) => i.group === 'tipo');
    const avisos = items.find((i) => i.id === 'avisos');
    const settings = items.find((i) => i.id === 'ajustes');
    const onHome = isSection('/');
    return (
      <nav data-nav="rail" aria-label={t('mainMenu')} className="hidden md:flex sticky top-0 h-dvh shrink-0 p-3">
        <div className="nav-glass flex flex-col items-center gap-2 py-3 w-[68px] rounded-[26px] overflow-y-auto">
          <NavLink
            to="/"
            end
            aria-label={t('items.home')}
            title={t('items.home')}
            aria-current={onHome ? 'page' : undefined}
            className={`w-11 h-11 mb-2 rounded-full grid place-items-center transition-all border-2 shrink-0 ${
              onHome
                ? 'nav-active border-[var(--selected-bg)]'
                : 'border-transparent hover:bg-surface-2'
            }`}
          >
            <img src="/vigiarr.png" alt="Vigiarr" className="w-8 h-8 object-contain drop-shadow-[0_0_10px_rgba(0,242,254,0.35)] hover:scale-105 transition-transform" />
          </NavLink>
          {main.map((i) => (
            <NavLink
              key={i.id}
              to={i.to ?? i.path}
              end={i.path === '/'}
              onMouseEnter={() => warmNav(i.to ?? i.path)}
              onFocus={() => warmNav(i.to ?? i.path)}
              aria-label={t(i.labelKey)}
              title={t(i.labelKey)}
              aria-current={isSection(i.path) ? 'page' : undefined}
              className={() => iconCls({ isActive: isSection(i.path) })}
            >
              {i.icon === 'docker' ? <DockerIcon className="w-[23px] h-[23px]" /> : i.icon}
            </NavLink>
          ))}
          {byType.length > 0 && (
            <div className={casaOpen ? 'flex flex-col items-center gap-1.5 py-1.5 px-1 rounded-[26px] bg-[var(--c-btn-bg)] border border-border' : 'contents'}>
              <button type="button" aria-label={t('group.home')} aria-expanded={casaOpen} title={t('group.home')} onClick={toggleCasa} className={`ms w-11 h-11 rounded-full text-[24px] transition-colors ${casaOpen ? 'bg-surface-2 text-ink' : 'text-muted hover:text-ink'}`}>home_app_logo</button>
              {casaOpen && byType.map((i) => (
                <NavLink key={i.id} to={i.to ?? i.path} onMouseEnter={() => prefetchRoute(i.to ?? i.path)} onFocus={() => prefetchRoute(i.to ?? i.path)} aria-label={t(i.labelKey)} title={t(i.labelKey)} aria-current={isSection(i.path) ? 'page' : undefined} className={() => iconCls({ isActive: isSection(i.path) })}>{i.icon}</NavLink>
              ))}
            </div>
          )}
          <div className="mt-auto flex flex-col items-center gap-2">
            {avisos && (
              <NavLink
                to={avisos.path}
                onMouseEnter={() => prefetchRoute(avisos.path)}
                onFocus={() => prefetchRoute(avisos.path)}
                aria-label={t(avisos.labelKey)}
                title={t(avisos.labelKey)}
                aria-current={isSection(avisos.path) ? 'page' : undefined}
                className={() => iconCls({ isActive: isSection(avisos.path) })}
              >
                {avisos.icon}
                {avisosCount && avisosCount.total > 0 && (
                  <span
                    aria-hidden
                    className={`absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full ${
                      avisosCount.criticos > 0
                        ? 'bg-red-500 shadow-[0_0_0_2px_rgba(239,68,68,0.3)] animate-pulse'
                        : avisosCount.graves > 0
                        ? 'bg-orange-500 shadow-[0_0_0_2px_rgba(249,115,22,0.3)]'
                        : 'bg-amber-500 shadow-[0_0_0_2px_rgba(245,158,11,0.3)]'
                    }`}
                  />
                )}
              </NavLink>
            )}
            {onOpenActivity && (
              <button type="button" aria-label={t('activity')} title={t('activity')} onClick={onOpenActivity} className="relative ms w-11 h-11 rounded-full text-[22px] text-muted hover:text-ink">
                vital_signs
                {running && <span aria-hidden className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-[var(--selected-bg)] shadow-[0_0_0_3px_rgba(47,123,245,.3)]" />}
              </button>
            )}
            <button type="button" aria-label={t('expandMenu')} title={t('expandMenu')} onClick={toggle} className="ms w-11 h-11 rounded-full text-[22px] text-muted hover:text-ink">left_panel_open</button>
            {settings && (
              <NavLink
                to={settings.path}
                onMouseEnter={() => prefetchRoute(settings.path)}
                onFocus={() => prefetchRoute(settings.path)}
                aria-label={t(settings.labelKey)}
                title={t(settings.labelKey)}
                aria-current={isSection(settings.path) ? 'page' : undefined}
                className={() => iconCls({ isActive: isSection(settings.path) })}
              >
                settings
              </NavLink>
            )}
            <NavLink
              to="/cuenta"
              onMouseEnter={() => prefetchRoute('/cuenta')}
              onFocus={() => prefetchRoute('/cuenta')}
              aria-label={t('myAccount')}
              title={`${user.username} · ${t('myAccount')}`}
              aria-current={isSection('/cuenta') ? 'page' : undefined}
              className={`rail-account-btn w-10 h-10 mt-1 rounded-full grid place-items-center font-bold transition-all bg-selected-bg text-selected-ink ${
                isSection('/cuenta') ? 'nav-active ring-2 ring-[var(--accent)]/60' : ''
              }`}
            >
              {initial}
            </NavLink>
          </div>
        </div>
      </nav>
    );
  }

  const avisosItem = items.find((i) => i.id === 'avisos');
  const onHome = isSection('/');
  return (
    <nav data-nav="rail" aria-label={t('mainMenu')} className="hidden md:flex sticky top-0 h-dvh shrink-0 p-3">
      <div className="nav-glass flex flex-col gap-0.5 w-[240px] rounded-[26px] px-3 py-4 overflow-y-auto">
        <div className="rail-brand flex items-center gap-2 px-1 py-1 mb-2 border-b border-border">
          <NavLink
            to="/"
            end
            aria-label={t('items.home')}
            aria-current={onHome ? 'page' : undefined}
            className={`flex items-center gap-2.5 flex-1 min-w-0 px-1.5 py-1 rounded-[13px] transition-colors border-2 ${
              onHome ? 'nav-active border-[var(--selected-bg)]' : 'border-transparent hover:bg-surface-2'
            }`}
          >
            <img src="/vigiarr.png" alt="Vigiarr" className="rail-logo w-8 h-8 shrink-0 object-contain drop-shadow-[0_0_10px_rgba(0,242,254,0.35)]" />
            <div className="min-w-0 flex-1">
              <div className="rail-name uppercase font-bold text-base tracking-wider bg-gradient-to-r from-cyan-400 via-sky-300 to-indigo-400 bg-clip-text text-transparent">Vigiarr</div>
              <span className="rail-sub">{t('tagline')}</span>
            </div>
          </NavLink>
          <button type="button" aria-label={t('collapseMenu')} title={t('collapseMenu')} onClick={toggle} className="ms w-8 h-8 rounded-full text-[18px] text-muted hover:text-ink shrink-0">left_panel_close</button>
        </div>
        <div className="rail-menu-h text-xs text-muted px-2.5 mt-1 mb-1">{t('menu')}</div>
        {items.filter((i) => !i.group && i.id !== 'inicio' && i.id !== 'ajustes' && i.id !== 'avisos').map((i) => (
          <NavLink key={i.id} to={i.to ?? i.path} end={i.path === '/'} onMouseEnter={() => warmNav(i.to ?? i.path)} onFocus={() => warmNav(i.to ?? i.path)} aria-label={t(i.labelKey)} aria-current={isSection(i.path) ? 'page' : undefined} className={() => rowCls({ isActive: isSection(i.path) })}>
            <NavIcon icon={i.icon} className="text-[20px]" />
            <span className="flex-1">{t(i.labelKey)}</span>
          </NavLink>
        ))}
        {items.some((i) => i.group === 'tipo') && (
          <button type="button" aria-expanded={casaOpen} onClick={toggleCasa} className="rail-type-h flex items-center gap-2 w-full text-xs text-muted px-2.5 mt-4 mb-1 hover:text-ink">
            <span aria-hidden className="ms text-[17px]">home_app_logo</span>
            <span className="flex-1 text-left">{t('group.home')}</span>
            <span aria-hidden className="ms text-[18px]">{casaOpen ? 'expand_less' : 'expand_more'}</span>
          </button>
        )}
        {casaOpen && (
          <div className="rail-submenu rounded-2xl p-1 bg-[var(--c-btn-bg)] border border-border/60 flex flex-col gap-0.5">
            {items.filter((i) => i.group === 'tipo').map((i) => (
              <NavLink key={i.id} to={i.to ?? i.path} onMouseEnter={() => prefetchRoute(i.to ?? i.path)} onFocus={() => prefetchRoute(i.to ?? i.path)} aria-label={t(i.labelKey)} aria-current={isSection(i.path) ? 'page' : undefined} className={() => rowCls({ isActive: isSection(i.path) })}>
                <span aria-hidden className="ms text-[20px]">{i.icon}</span>
                {t(i.labelKey)}
              </NavLink>
            ))}
          </div>
        )}
        {current?.children && (
          <>
            <div className="rail-submenu-title text-xs text-muted px-2.5 mt-4 mb-1">{t(current.labelKey)}</div>
            <div className="rail-submenu rounded-2xl p-1 bg-[var(--c-btn-bg)] flex flex-col gap-0.5">
              {current.children.filter((c) => !c.adminOnly || isAdmin).map((c) => (
                <NavLink key={c.path} to={c.path} end={c.end} onMouseEnter={() => warmNav(c.path)} onFocus={() => warmNav(c.path)} className={({ isActive }: { isActive: boolean }) => `c-mi rail-sub-item !text-[13.5px] flex items-center gap-2.5 h-9 px-2.5 rounded-[11px] transition-colors ${isActive ? 'nav-active font-semibold !text-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_12%,transparent)]' : ''}`}>
                  <NavIcon icon={c.icon} className="text-[18px]" />
                  {t(c.labelKey)}
                </NavLink>
              ))}
            </div>
          </>
        )}
        <div className="mt-auto flex flex-col gap-1 pt-2">
          {avisosItem && (
            <NavLink to={avisosItem.path} aria-label={t(avisosItem.labelKey)} aria-current={isSection(avisosItem.path) ? 'page' : undefined} className={() => rowCls({ isActive: isSection(avisosItem.path) })}>
              <NavIcon icon={avisosItem.icon} className="text-[20px]" />
              <span className="flex-1">{t(avisosItem.labelKey)}</span>
              {avisosCount && avisosCount.total > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                  avisosCount.criticos > 0
                    ? 'bg-red-500/20 text-red-500'
                    : avisosCount.graves > 0
                    ? 'bg-orange-500/20 text-orange-500'
                    : 'bg-amber-500/20 text-amber-500'
                }`}>
                  {avisosCount.total}
                </span>
              )}
            </NavLink>
          )}
          {onOpenActivity && (
            <button type="button" onClick={onOpenActivity} className="c-mi flex items-center gap-2.5 h-10 px-3 rounded-[13px] text-sm font-semibold hover:bg-surface-2 transition-colors">
              <span aria-hidden className="ms text-[20px]">vital_signs</span>
              {t('activity')}
              {running && <span aria-hidden className="ml-auto w-2.5 h-2.5 rounded-full bg-[var(--ok)]" />}
            </button>
          )}
          {items.some((i) => i.id === 'ajustes') && (
            <NavLink
              to="/ajustes"
              onMouseEnter={() => prefetchRoute('/ajustes')}
              onFocus={() => prefetchRoute('/ajustes')}
              aria-label={t('items.settings')}
              aria-current={isSection('/ajustes') ? 'page' : undefined}
              className={() => rowCls({ isActive: isSection('/ajustes') })}
            >
              <NavIcon icon="settings" className="text-[20px]" />
              <span className="flex-1">{t('items.settings')}</span>
            </NavLink>
          )}
          <div className="rail-user pt-2 mt-1 border-t border-border">
            <NavLink
              to="/cuenta"
              onMouseEnter={() => prefetchRoute('/cuenta')}
              onFocus={() => prefetchRoute('/cuenta')}
              aria-label={t('myAccount')}
              aria-current={isSection('/cuenta') ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-2 py-2 rounded-[13px] transition-colors ${
                isSection('/cuenta') ? 'nav-active bg-selected-bg !text-selected-ink' : 'hover:bg-surface-2'
              }`}
            >
              <span
                style={isSection('/cuenta') ? { background: 'rgba(255,255,255,0.2)', color: 'var(--selected-ink)' } : { background: 'var(--selected-bg)', color: 'var(--selected-ink)' }}
                className="w-9 h-9 shrink-0 rounded-full grid place-items-center font-bold"
              >{initial}</span>
              <div className="min-w-0 flex-1">
                <div className="font-bold text-sm truncate">{user.username}</div>
                <div className={`text-[11px] ${isSection('/cuenta') ? 'text-selected-ink opacity-80' : 'text-muted'}`}>{t('myAccount')}</div>
              </div>
            </NavLink>
          </div>
        </div>
      </div>
    </nav>
  );
}
