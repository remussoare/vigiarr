import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { CasaState } from './types';
import { initials } from './format';
import { useAvisosCount } from '../avisos/useAvisos';

/** Who is home (Home Assistant people) and the alerts bell. */
export function Presence({ people }: { people: CasaState['people'] }) {
  const { t } = useTranslation('casa');
  const { data: count } = useAvisosCount();
  const hasAlerts = !!(count && count.total > 0);
  const dotColor = count?.criticos
    ? '!bg-red-500 animate-pulse'
    : count?.graves
    ? '!bg-orange-500'
    : count?.avisos
    ? '!bg-amber-500'
    : '';

  return (
    <div className="people">
      {people.map((p, i) => (
        <span key={p.id} className={`av${i % 2 ? ' b' : ''}`} title={t(p.home === true ? 'presence.atHome' : p.home === false ? 'presence.away' : 'presence.unknown', { name: p.name })}>
          {initials(p.name)}
          <i className={p.home ? 'in' : ''} />
        </span>
      ))}
      <Link
        to="/avisos"
        className="ib"
        aria-label={t('presence.alerts')}
        title={hasAlerts ? t('presence.alertsActive', { count: count?.total }) : t('presence.alerts')}
      >
        <span className="ms" aria-hidden="true">notifications</span>
        {hasAlerts && <span className={`dot ${dotColor}`} aria-hidden="true" />}
      </Link>
    </div>
  );
}
