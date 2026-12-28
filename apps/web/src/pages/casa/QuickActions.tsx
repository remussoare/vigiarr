import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import type { CasaState } from './types';
import { useCasaActions } from './actions';
import { GarageSlide } from './devices/GarageSlide';
import { applianceIcon, lightIcon, mediaIcon } from './devices/icons';

/** Quick access: Turn off lights · Garage (slide) · Movie mode… */
export function QuickActions({ state }: { state: CasaState }) {
  const { t } = useTranslation('casa');
  const { quick } = useCasaActions();
  const on = Object.values(state.devices).filter((d) => d.kind === 'light' && d.state === 'on').length;
  return (
    <div className="acts" role="group" aria-label={t('quick.aria')}>
      {state.quick.map((q) => {
        if (q.kind === 'garage' && q.entityId && state.devices[q.entityId]) {
          return <GarageSlide key={q.id} d={state.devices[q.entityId]} label={q.label} onComplete={() => void quick(q.id, { confirm: true }, t('quick.failMove', { label: q.label }))} />;
        }
        if (q.kind === 'lights-off') {
          return (
            <motion.button whileTap={{ scale: 0.96 }} key={q.id} type="button" className="btn pri" aria-label={on === 0 ? t('quick.lightsOffNone') : t('quick.lightsOffAria', { count: on })} disabled={on === 0} onClick={() => void quick('lights-off', undefined, t('quick.failLightsOff'))}>
              <span className="ms f" aria-hidden="true">lightbulb</span><b className="n">{on}</b>{t('quick.turnOff')}
            </motion.button>
          );
        }
        if (q.kind === 'toggle' && q.entityId && state.devices[q.entityId]) {
          const d = state.devices[q.entityId];
          const icon = d.kind === 'light' ? lightIcon(d.name, d.attrs.icon) : d.kind === 'media' ? mediaIcon(d.name, d.attrs.icon, d.attrs.deviceClass) : d.kind === 'blind' ? 'blinds' : applianceIcon(d.name, d.attrs.icon);
          return (
            <motion.button whileTap={{ scale: 0.96 }} key={q.id} type="button" className={`btn${q.on ? ' qon' : ''}`} aria-pressed={!!q.on} disabled={!d.available} onClick={() => void quick(q.id, undefined, t('quick.failToggle', { label: q.label }))}>
              <span className={`ms${q.on ? ' f' : ''}`} aria-hidden="true">{icon}</span>{q.label}
            </motion.button>
          );
        }
        return (
          <motion.button whileTap={{ scale: 0.96 }} key={q.id} type="button" className="btn" onClick={() => void quick(q.id, undefined, t('quick.failActivate', { label: q.label }))}>
            <span className="ms" aria-hidden="true">{q.icon}</span>{q.label}
          </motion.button>
        );
      })}
    </div>
  );
}
