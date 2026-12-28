import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import type { CasaState, Device, Zone } from './types';
import { temp } from './format';
import { lightsPhrase, litCount, openBlinds, zoneDevices } from './summary';
import { useCasaActions } from './actions';
import { LightChip } from './devices/LightChip';
import { BlindRow } from './devices/BlindRow';
import { ClimateCard } from './devices/ClimateCard';
import { MediaRow } from './devices/MediaRow';
import { SceneRow } from './devices/SceneRow';
import { ApplianceTile } from './devices/ApplianceRow';
import { GarageSlide } from './devices/GarageSlide';

/** Window for a room with all its devices. Modal `<dialog>`: focus stays inside and Escape closes it. */
export function RoomDialog({ state, zone, floorName, onClose }: { state: CasaState; zone: Zone; floorName: string; onClose: () => void }) {
  const { t } = useTranslation('casa');
  const ref = useRef<HTMLDialogElement>(null);
  const { act, lightsOff } = useCasaActions();
  const devs = zoneDevices(state, zone);
  const of = (k: Device['kind']) => devs.filter((d) => d.kind === k);
  const lights = of('light');
  const blinds = of('blind');
  const lit = litCount(devs);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal();
    } else el.setAttribute('open', '');
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    el.addEventListener('keydown', esc);
    return () => {
      el.removeEventListener('keydown', esc);
      if (typeof el.close === 'function' && el.open) el.close();
      opener?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const left = lights.length + blinds.length + of('garage').length > 0;
  const rightCount = of('climate').length + of('media').length + of('appliance').length + of('scene').length;
  const sub = [floorName, zone.temp != null ? temp(zone.temp) : null, lights.length ? lightsPhrase(lit) : null].filter(Boolean).join(' · ');

  return (
    <dialog
      ref={ref} className="casa casa-dlg" aria-labelledby="casa-dlg-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div className={`dlg${left && rightCount > 0 ? '' : ' one'}`} initial={{ opacity: 0, y: 6, scale: 0.985 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}>
        <div className="dh">
          <span className="ms ri" aria-hidden="true">{zone.icon}</span>
          <div><h2 id="casa-dlg-title">{zone.name}</h2><p>{sub}</p></div>
          {lights.length > 0 && (
            <button type="button" className="btn sm" onClick={() => void lightsOff(`/casa/zone/${encodeURIComponent(zone.id)}/off`, lights, zone.name)}>
              <span className="ms" aria-hidden="true">power_settings_new</span>{t('dialog.turnOffAll')}
            </button>
          )}
          <button type="button" className="ib x" aria-label={t('dialog.close')} onClick={onClose}><span className="ms" aria-hidden="true">close</span></button>
        </div>
        <div className={`dg${left && rightCount > 0 ? '' : ' one'}`}>
          {(left || rightCount === 0) && <div>
            {lights.length > 0 && (
              <>
                <h3>{t('dialog.lights')} <span>{t('dialog.ofTotal', { n: lit, total: lights.length })}</span></h3>
                <div className="lts">
                  {lights.map((d) => (
                    <LightChip
                      key={d.id} d={d} onToggle={() => void act(d, 'toggle')}
                      onBrightness={(v) => void act(d, 'brightness', { value: v })}
                      onColor={(h, s) => void act(d, 'color', { value: { h, s } })}
                    />
                  ))}
                </div>
              </>
            )}
            {blinds.length > 0 && (
              <>
                <h3>{t('dialog.blinds')} <span>{openBlinds(devs) === 0 ? t('dialog.allClosed') : t('dialog.blindsOpen', { count: openBlinds(devs) })}</span></h3>
                <ul className="list">
                  {blinds.map((d) => (
                    <BlindRow key={d.id} d={d} onCmd={(a) => void act(d, a)} onPosition={(v) => void act(d, 'position', { value: v })} />
                  ))}
                </ul>
              </>
            )}
            {of('garage').map((d) => (
              <div key={d.id}>
                <h3>{t('dialog.garage')}</h3>
                <GarageSlide d={d} onComplete={() => void act(d, d.state === 'closed' ? 'open' : 'close', { confirm: true })} />
              </div>
            ))}
            {!left && rightCount === 0 && <p className="zlabel">{t('dialog.nothing')}</p>}
          </div>}
          {rightCount > 0 && (
            <div>
              {of('climate').length > 0 && (
                <>
                  <h3>{t('dialog.climate')}</h3>
                  {of('climate').map((d) => (
                    <ClimateCard
                      key={d.id} d={d}
                      onTemperature={(t) => void act(d, 'temperature', { value: t })}
                      onMode={(m) => void act(d, 'mode', { value: m })}
                      onFan={(m) => void act(d, 'fan', { value: m })}
                      onSwing={(m) => void act(d, 'swing', { value: m })}
                    />
                  ))}
                </>
              )}
              {of('media').length > 0 && (
                <>
                  <h3>{t('dialog.media')}</h3>
                  <ul className="list">{of('media').map((d) => <MediaRow key={d.id} d={d} onPower={(on) => void act(d, on ? 'on' : 'off')} />)}</ul>
                </>
              )}
              {of('appliance').length > 0 && (
                <>
                  <h3>{t('dialog.appliances')}</h3>
                  <div className="lts">{of('appliance').map((d) => <ApplianceTile key={d.id} d={d} onToggle={(on) => void act(d, on ? 'on' : 'off')} />)}</div>
                </>
              )}
              {of('scene').length > 0 && (
                <>
                  <h3>{t('dialog.scene')}</h3>
                  <ul className="list">{of('scene').map((d) => <SceneRow key={d.id} d={d} onActivate={() => void act(d, 'activate')} />)}</ul>
                </>
              )}
            </div>
          )}
        </div>
      </motion.div>
    </dialog>
  );
}
