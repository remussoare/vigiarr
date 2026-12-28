import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';

/**
 * Tile for something that turns on and off (light, plug…): icon, name and dot.
 * The state is shown by color (amber = on), without text; only "Unavailable" is written.
 */
export function SwitchTile({ icon, name, zone, tile, on, available, onToggle, ariaLabel }: {
  icon: string;
  name: string;
  zone?: string;
  tile?: boolean;
  on: boolean;
  available: boolean;
  onToggle: () => void;
  ariaLabel: string;
}) {
  const { t } = useTranslation('casa');
  return (
    <motion.button
      type="button" className={`lt${tile ? ' tile' : ''}${on ? ' on' : ''}`} aria-pressed={on} disabled={!available} onClick={onToggle} aria-label={ariaLabel}
      whileTap={available ? { scale: 0.95 } : undefined} transition={{ type: 'spring', stiffness: 600, damping: 30 }}
    >
      <motion.span className="ms" aria-hidden="true" animate={{ scale: on ? 1.12 : 1 }} transition={{ type: 'spring', stiffness: 500, damping: 18 }}>{icon}</motion.span>
      <span>
        <b>{name}</b>
        {!available && <small>{t('switch.unavailable')}</small>}
        {zone && <small className="zlabel">{zone}</small>}
      </span>
      <i className="d" />
    </motion.button>
  );
}
