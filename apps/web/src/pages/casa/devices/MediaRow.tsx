import { useTranslation } from 'react-i18next';
import type { Device } from '../types';
import { mediaIcon } from './icons';

const STATE_IDS = new Set(['off', 'on', 'idle', 'playing', 'paused', 'standby']);

/** Media: name, status and power button. */
export function MediaRow({ d, onPower }: { d: Device; onPower: (on: boolean) => void }) {
  const { t } = useTranslation('casa');
  const off = d.state === 'off' || d.state === 'standby';
  return (
    <li>
      <span className="li">
        <span className="ms" aria-hidden="true">{mediaIcon(d.name, d.attrs.icon, d.attrs.deviceClass)}</span>
        <b>{d.name}</b>
        <small>{d.available ? (STATE_IDS.has(d.state) ? t(`media.state.${d.state}`) : d.state) : t('media.unavailable')}</small>
      </span>
      <button type="button" className="ib sm" disabled={!d.available} aria-pressed={!off} aria-label={t(off ? 'media.turnOn' : 'media.turnOff', { name: d.name })} onClick={() => onPower(off)}>
        <span className="ms" aria-hidden="true">power_settings_new</span>
      </button>
    </li>
  );
}
