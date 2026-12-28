import { useTranslation } from 'react-i18next';
import i18n from '../../../i18n';
import type { Device } from '../types';
import { pct } from '../format';
import { RangeControl } from './RangeControl';

export const blindText = (d: Device): string => {
  if (!d.available) return i18n.t('casa:blind.unavailable');
  if (d.state === 'opening') return i18n.t('casa:blind.raising');
  if (d.state === 'closing') return i18n.t('casa:blind.lowering');
  const p = d.attrs.position;
  if (d.state === 'closed' || p === 0) return i18n.t('casa:blind.closed');
  return p != null ? i18n.t('casa:blind.openPct', { pct: p }) : i18n.t('casa:blind.open');
};

/** A blind: icon, name and state, position bar and ↑ ‖ ↓. */
export function BlindRow({ d, zone, onCmd, onPosition }: { d: Device; zone?: string; onCmd: (a: 'open' | 'stop' | 'close') => void; onPosition?: (pct: number) => void }) {
  const { t } = useTranslation('casa');
  const p = d.state === 'closed' ? 0 : (d.attrs.position ?? (d.state === 'open' ? 100 : 0));
  return (
    <li className={`blind${onPosition && d.caps.position ? ' wrap' : ''}`}>
      <span className="ms bi" aria-hidden="true">blinds</span>
      <span className="li">
        <b>{d.name}</b>
        <small>{blindText(d)}{zone ? ` · ${zone}` : ''}</small>
      </span>
      <span className="bb">
        <button type="button" aria-label={t('blind.raiseAria', { name: d.name })} title={t('blind.raise')} disabled={!d.available} onClick={() => onCmd('open')}><span className="ms" aria-hidden="true">arrow_upward</span></button>
        <button type="button" aria-label={t('blind.stopAria', { name: d.name })} title={t('blind.stop')} disabled={!d.available} onClick={() => onCmd('stop')}><span className="ms" aria-hidden="true">pause</span></button>
        <button type="button" aria-label={t('blind.lowerAria', { name: d.name })} title={t('blind.lower')} disabled={!d.available} onClick={() => onCmd('close')}><span className="ms" aria-hidden="true">arrow_downward</span></button>
      </span>
      {onPosition && d.caps.position && (
        <RangeControl
          value={p} min={0} max={100} step={10} tone="home" label={t('blind.position', { name: d.name })} format={pct}
          onCommit={onPosition} disabled={!d.available} minusLabel={t('blind.lowerBit', { name: d.name })} plusLabel={t('blind.raiseBit', { name: d.name })}
        />
      )}
    </li>
  );
}
