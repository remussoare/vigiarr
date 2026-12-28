import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { detailHref, hasProblem, useContainerHealth, type ContainerHealth } from './ContainerBits';
import type { ContainerView } from './types';

function Pill({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' }) {
  return <span className={`s-pill ${tone ? `s-pill-${tone}` : ''}`}>{children}</span>;
}
const Dot = ({ color }: { color: string }) => <i className="inline-block w-[7px] h-[7px] rounded-full" style={{ background: color }} />;

/** Alerts derived from the current state of the containers, from most to least severe. */
const HEALTH_ICON: Record<string, string> = { restarts: 'restart_alt', ram: 'trending_up', cpu: 'speed', log_size: 'description', log_errors: 'error' };

function alertsOf(list: ContainerView[], health: Record<string, ContainerHealth> = {}) {
  const fromHealth = list
    .filter((c) => c.status !== 'hidden')
    .flatMap((c) => (Array.isArray(health[c.name]?.alerts) ? health[c.name].alerts : []).map((a) => ({ c, grave: a.severity === 'bad', title: `${c.name}: ${a.title}`, detail: a.detail, icon: HEALTH_ICON[a.kind] ?? 'warning' })));
  return [...stateAlerts(list), ...fromHealth].sort((a, b) => Number(b.grave) - Number(a.grave));
}

function stateAlerts(list: ContainerView[]) {
  const rank = (c: ContainerView) => (c.state === 'dead' || c.state === 'exited' ? 0 : c.state === 'restarting' ? 1 : 2);
  return list
    .filter((c) => c.status !== 'hidden' && hasProblem(c))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((c) => {
      const grave = rank(c) < 2;
      const title =
        c.state === 'exited' || c.state === 'dead'
          ? i18n.t('containers:alerts.stopped', { name: c.name })
          : c.state === 'restarting'
            ? i18n.t('containers:alerts.restarting', { name: c.name })
            : c.health === 'starting'
              ? i18n.t('containers:alerts.notChecked', { name: c.name })
              : i18n.t('containers:alerts.unhealthy', { name: c.name });
      const detail =
        c.lastExit && (c.state === 'exited' || c.state === 'dead')
          ? i18n.t(c.lastExit.oom ? 'containers:life.exitOom' : 'containers:life.exit', { code: c.lastExit.code })
          : c.restartCount > 0
            ? i18n.t('containers:alerts.restartsTotal', { count: c.restartCount })
            : c.health === 'starting'
              ? i18n.t('containers:alerts.notConfirmed')
              : i18n.t('containers:alerts.failsHealth');
      return { c, grave, title, detail, icon: c.state === 'restarting' ? 'restart_alt' : grave ? 'error' : 'heart_broken' };
    });
}

export function ContainerAlerts({ list }: { list: ContainerView[] }) {
  const { t } = useTranslation('containers');
  const [all, setAll] = useState(false);
  const alerts = alertsOf(list, useContainerHealth() ?? {});
  const graves = alerts.filter((a) => a.grave).length;
  const shown = all ? alerts : alerts.slice(0, 2);
  return (
    <section aria-label={t('alerts.title')} className="bg-surface border border-border rounded-card p-4">
      <div className="flex items-center gap-2 flex-wrap">
        <b className="text-[15px]">{t('alerts.title')}</b>
        {alerts.length === 0 ? (
          <span className="c-sub ml-1">{t('alerts.none')}</span>
        ) : (
          <>
            {graves > 0 && <span className="ml-auto"><Pill tone="bad"><Dot color="#e5484d" />{t('alerts.severe', { count: graves })}</Pill></span>}
            {alerts.length - graves > 0 && <span className={graves ? '' : 'ml-auto'}><Pill tone="warn"><Dot color="#e09b00" />{alerts.length - graves}</Pill></span>}
            {alerts.length > 2 && (
              <button type="button" className="s-exp" onClick={() => setAll((v) => !v)}>
                {all ? t('alerts.hide') : t('alerts.showAll', { count: alerts.length })}
                <span aria-hidden className="ms text-[18px]">{all ? 'expand_less' : 'expand_more'}</span>
              </button>
            )}
          </>
        )}
      </div>
      {shown.length > 0 && (
        <div className="mt-2">
          {shown.map((a) => (
            <Link key={`${a.c.id}-${a.title}`} to={detailHref(a.c)} className="s-act">
              <span aria-hidden className="ms" style={a.grave ? { color: 'var(--bad-ink)', background: 'var(--bad-bg)' } : { color: 'var(--c-warn-ink)', background: 'var(--c-warn-bg)' }}>
                {a.icon}
              </span>
              <div className="min-w-0">
                <b className="text-[13px]">{a.title}</b>
                <div className="c-sub !text-[11px]">{a.detail}</div>
              </div>
            </Link>
          ))}
          {!all && alerts.length > 2 && <div className="c-sub !text-[11.5px] mt-1.5">{t('alerts.more', { count: alerts.length - 2, names: [...new Set(alerts.slice(2).map((a) => a.c.name))].join(', ') })}</div>}
        </div>
      )}
    </section>
  );
}
