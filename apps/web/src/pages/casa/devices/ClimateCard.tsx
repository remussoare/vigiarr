import { useTranslation } from 'react-i18next';
import i18n from '../../../i18n';
import { RangeControl } from './RangeControl';
import type { Device } from '../types';
import { nf, temp } from '../format';

const MODE_IDS = new Set(['off', 'heat', 'cool', 'dry', 'fan_only', 'auto', 'heat_cool']);
const modeLabel = (m: string) => (MODE_IDS.has(m) ? i18n.t(`casa:climate.modes.${m}`) : m);
const stateLabel = (d: Device) => {
  if (!d.available) return i18n.t('casa:climate.unavailable');
  const base = modeLabel(d.state);
  return d.attrs.target != null ? i18n.t('casa:climate.stateTarget', { mode: base, temp: temp(d.attrs.target) }) : base;
};
const FAN_IDS = new Set(['auto', 'low', 'medium', 'high', 'quiet', 'turbo', 'medium_low', 'medium_high']);
const fanLabel = (m: string) => (FAN_IDS.has(m) ? i18n.t(`casa:climate.fan.${m}`) : m);
const OTHER_MODE = new Set(['dry', 'fan_only', 'auto', 'heat_cool']);

/** Climate: temperature bar with scale and state. A/Cs also get Cool / Heat / Off; the rest goes under "More". */
export function ClimateCard({ d, onTemperature, onMode, onFan, onSwing }: {
  d: Device;
  onTemperature: (t: number) => void;
  onMode: (m: string) => void;
  onFan: (m: string) => void;
  onSwing: (m: string) => void;
}) {
  const { t } = useTranslation('casa');
  const min = d.caps.minTemp ?? 7;
  const max = d.caps.maxTemp ?? 35;
  const step = d.caps.step ?? 0.5;
  const modes = d.caps.hvacModes ?? [];
  const isAc = modes.includes('cool');
  const target = d.attrs.target ?? null;
  const current = d.attrs.current ?? null;
  // Only one mode besides off (e.g. heating): changing the target while it is off turns it on.
  const onlyMode = modes.filter((m) => m !== 'off');
  const commit = (t: number) => {
    onTemperature(t);
    if (d.state === 'off' && onlyMode.length === 1) onMode(onlyMode[0]);
  };
  const rounded = (v: number) => nf(Math.round(v * 2) / 2, 0, 1);
  const extraModes = modes.filter((m) => OTHER_MODE.has(m) && m !== 'off');
  const hasMore = isAc && (extraModes.length > 0 || (d.caps.fanModes?.length ?? 0) > 0 || (d.caps.swingModes?.length ?? 0) > 0);
  return (
    <div className="clima">
      <div className="ch">
        <span className="ms ci" aria-hidden="true">device_thermostat</span>
        <span className="li"><b>{d.name}</b><small>{stateLabel(d)}</small></span>
        <span className="big" aria-label={t('climate.currentAria', { temp: temp(d.attrs.current) })}>{temp(d.attrs.current)}</span>
      </div>
      <div className="tgtl"><span>{t('climate.target')}</span><small>{rounded(min)}° – {rounded(max)}°</small></div>
      <RangeControl
        value={target} rest={current} min={min} max={max} step={step}
        label={t('climate.targetAria', { name: d.name })} format={temp}
        onCommit={commit} disabled={!d.available}
        minusLabel={t('climate.lowerTemp', { name: d.name })} plusLabel={t('climate.raiseTemp', { name: d.name })}
      />
      {isAc && (
        <div className="modes" role="group" aria-label={t('climate.modeAria', { name: d.name })}>
          {([['cool', t('climate.buttons.cool'), 'ac_unit'], ['heat', t('climate.buttons.heat'), 'local_fire_department'], ['off', t('climate.buttons.off'), 'power_settings_new']] as const)
            .filter(([m]) => modes.includes(m))
            .map(([m, label, icon]) => (
              <button key={m} type="button" aria-pressed={d.state === m} disabled={!d.available} onClick={() => onMode(m)}>
                <span className="ms" aria-hidden="true" style={{ fontSize: 16 }}>{icon}</span>{label}
              </button>
            ))}
        </div>
      )}
      {hasMore && (
        <details className="more">
          <summary>{t('climate.more')}</summary>
          {extraModes.length > 0 && (
            <div className="modes" role="group" aria-label={t('climate.otherModes', { name: d.name })}>
              {extraModes.map((m) => <button key={m} type="button" aria-pressed={d.state === m} onClick={() => onMode(m)}>{modeLabel(m)}</button>)}
            </div>
          )}
          {(d.caps.fanModes?.length ?? 0) > 0 && (
            <label>{t('climate.fanLabel')}<br />
              <select value={d.attrs.fan ?? ''} onChange={(e) => onFan(e.target.value)}>
                {d.attrs.fan == null && <option value="" disabled>—</option>}
                {d.caps.fanModes!.map((m) => <option key={m} value={m}>{fanLabel(m)}</option>)}
              </select>
            </label>
          )}
          {(d.caps.swingModes?.length ?? 0) > 0 && (
            <label>{t('climate.swingLabel')}<br />
              <select value={d.attrs.swing ?? ''} onChange={(e) => onSwing(e.target.value)}>
                {d.attrs.swing == null && <option value="" disabled>—</option>}
                {d.caps.swingModes!.map((m) => <option key={m} value={m}>{m.replace(/_/g, ' ')}</option>)}
              </select>
            </label>
          )}
        </details>
      )}
    </div>
  );
}
