import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import type { Device, Zone } from './types';
import { temp } from './format';
import { litCount, openBlinds, activeDevices } from './summary';
import { garageText } from './devices/GarageSlide';

/** Card or tile for a room: amber if any light is on. */
export function RoomTile({
  zone,
  devs,
  onOpen,
  view = 'tarjetas',
}: {
  zone: Zone;
  devs: Device[];
  onOpen: () => void;
  view?: 'tarjetas' | 'tarjetas-2' | 'baldosas' | 'baldosas-v3';
}) {
  const { t } = useTranslation('casa');
  const lit = litCount(devs);
  const aria = lit ? t('tile.ariaLit', { name: zone.name, count: lit }) : zone.name;
  const blinds = openBlinds(devs);
  const garage = devs.find((d) => d.kind === 'garage');
  const actives = activeDevices(devs);

  if (view === 'baldosas' || view === 'baldosas-v3') {
    const isV3 = view === 'baldosas-v3';

    const activesBlock = (
      <div className={isV3 ? 'rb-mid' : 'rb-bottom'}>
        {actives.length > 0 ? (
          <div className="rb-actives">
            {actives.map((a) => (
              <span key={a.kind} className={`rb-chip c-${a.kind}`} title={a.label}>
                <span className={`ms${a.fill ? ' f' : ''}`} aria-hidden="true">{a.icon}</span>
                {(a.kind === 'light' || a.count > 1) && <span className="rb-chip-n">{a.count}</span>}
              </span>
            ))}
          </div>
        ) : (
          <span className="rb-muted">{t('tile.allOff')}</span>
        )}
      </div>
    );

    const nameBlock = (
      <div className={isV3 ? 'rb-bottom' : 'rb-mid'}>
        <span className="rb-name truncate" title={zone.name}>{zone.name}</span>
      </div>
    );

    return (
      <li>
        <motion.button
          whileTap={{ scale: 0.96 }}
          type="button"
          className={`room room-baldosa${isV3 ? ' v3' : ''}${lit ? ' on' : ''}`}
          onClick={onOpen}
          aria-label={aria}
        >
          <div className="rb-top">
            <span className="ms ri" aria-hidden="true">{zone.icon}</span>
            {zone.temp != null && (
              <span className="rb-temp">
                {temp(zone.temp)}
              </span>
            )}
          </div>

          {isV3 ? (
            <>
              {activesBlock}
              {nameBlock}
            </>
          ) : (
            <>
              {nameBlock}
              {activesBlock}
            </>
          )}
        </motion.button>
      </li>
    );
  }

  if (view === 'tarjetas-2') {
    return (
      <li>
        <motion.button
          whileTap={{ scale: 0.98 }}
          type="button"
          className={`room room-card-2${lit ? ' on' : ''}`}
          onClick={onOpen}
          aria-label={aria}
        >
          <div className="rc2-top">
            <span className="ms ri" aria-hidden="true">{zone.icon}</span>
            <span className="rn"><b>{zone.name}</b></span>
            {zone.temp != null && <span className="t">{temp(zone.temp)}</span>}
            <span className="ms go" aria-hidden="true">chevron_right</span>
          </div>
          <div className="rc2-bottom">
            {actives.length > 0 ? (
              <div className="rb-actives">
                {actives.map((a) => (
                  <span key={a.kind} className={`rb-chip c-${a.kind}`} title={a.label}>
                    <span className={`ms${a.fill ? ' f' : ''}`} aria-hidden="true">{a.icon}</span>
                    {(a.kind === 'light' || a.count > 1) && <span className="rb-chip-n">{a.count}</span>}
                  </span>
                ))}
              </div>
            ) : (
              <span className="rb-muted">{t('tile.allOff')}</span>
            )}
          </div>
        </motion.button>
      </li>
    );
  }

  return (
    <li>
      <motion.button whileTap={{ scale: 0.98 }} type="button" className={`room${lit ? ' on' : ''}`} onClick={onOpen} aria-label={aria}>
        <span className="ms ri" aria-hidden="true">{zone.icon}</span>
        <span className="rn"><b>{zone.name}</b></span>
        <span className="tags">
          {lit > 0 && <span className="t lit"><span className="ms f" aria-hidden="true">lightbulb</span>{lit}</span>}
          {zone.temp != null && <span className="t">{temp(zone.temp)}</span>}
          {blinds > 0 && <span className="t"><span className="ms" aria-hidden="true">blinds</span>{blinds}</span>}
          {garage && <span className="t"><span className="ms" aria-hidden="true">garage</span>{garageText(garage.state)}</span>}
        </span>
        <span className="ms go" aria-hidden="true">chevron_right</span>
      </motion.button>
    </li>
  );
}
