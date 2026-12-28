import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { EnergyDay, EnergyNow } from './types';
import { kwh, pct, power } from './format';

const batIcon = (soc: number | null) =>
  soc == null ? 'battery_unknown' : soc >= 92 ? 'battery_full' : soc >= 78 ? 'battery_6_bar' : soc >= 56 ? 'battery_5_bar' : soc >= 42 ? 'battery_4_bar' : soc >= 28 ? 'battery_3_bar' : soc >= 14 ? 'battery_2_bar' : 'battery_1_bar';

/** Energy pill: panels · battery · house · grid and what was produced today. Leads to /energia. */
export function EnergyPill({ now, day }: { now?: EnergyNow; day?: EnergyDay }) {
  const { t } = useTranslation('energy');
  const a = now?.active;
  const bat = now?.batW ?? null;
  const batSmall = bat == null ? '' : a?.batToInv ? `−${power(bat)}` : a?.invToBat ? `+${power(-bat)}` : '';
  const batKey = bat == null || !(a?.batToInv || a?.invToBat) ? 'aria' : a?.batToInv ? 'ariaDischarging' : 'ariaCharging';
  const label = t(`pill.${batKey}`, { pv: power(now?.pvW), bat: pct(now?.batSoc), batPower: power(a?.batToInv ? bat : bat == null ? null : -bat), load: power(now?.loadW), grid: power(now?.gridW == null ? null : Math.abs(now.gridW)), today: kwh(day?.production) });
  return (
    <Link to="/energia" className="flow" aria-label={label}>
      <span className={`fs${a?.pvToInv ? '' : ' off'}`}><span className="ms" aria-hidden="true">solar_power</span><b>{power(now?.pvW)}</b><small>{t('pill.solar')}</small></span>
      <span className={`fl${a?.pvToInv ? ' on' : ''}`} aria-hidden="true" />
      <span className="fs bat"><span className="ms" aria-hidden="true">{batIcon(now?.batSoc ?? null)}</span><b>{pct(now?.batSoc)}</b><small>{batSmall}</small></span>
      <span className={`fl${a?.batToInv || a?.invToBat ? ' on' : ''}`} aria-hidden="true" />
      <span className="fs home"><span className="ms" aria-hidden="true">home</span><b>{power(now?.loadW)}</b><small>{t('pill.home')}</small></span>
      <span className={`fl${a?.gridToInv || a?.invToGrid ? ' on' : ''}`} aria-hidden="true" />
      <span className={`fs${a?.gridToInv || a?.invToGrid ? '' : ' off'}`}><span className="ms" aria-hidden="true">bolt</span><b>{power(now?.gridW == null ? null : Math.abs(now.gridW))}</b><small>{t('pill.grid')}</small></span>
      <span className="fsep" />
      <span className="fs"><span className="ms" aria-hidden="true">wb_sunny</span><b>{kwh(day?.production)}</b><small>{t('pill.today')}</small></span>
    </Link>
  );
}
