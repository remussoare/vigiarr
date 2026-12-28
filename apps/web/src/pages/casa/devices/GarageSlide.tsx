import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { animate, motion, useMotionValue } from 'motion/react';
import i18n from '../../../i18n';
import type { Device } from '../types';

const GARAGE_STATES = new Set(['closed', 'open', 'opening', 'closing', 'unavailable']);
export const garageText = (state: string): string => (GARAGE_STATES.has(state) ? i18n.t(`casa:garage.state.${state}`) : state);

const TRACK = 44; // track width (px)
const KNOB = 20; // thumb

/**
 * Garage: the thumb must be dragged all the way (or Enter/Space pressed with focus on it).
 * A single click does nothing; `onComplete` is called only when the gesture is completed. If released early, it springs back.
 */
export function GarageSlide({ d, onComplete, label: name, className = '' }: { d: Device; onComplete: () => void; label?: string; className?: string }) {
  const { t } = useTranslation('casa');
  const title = name ?? d.name;
  const busy = d.state === 'opening' || d.state === 'closing' || !d.available;
  const x = useMotionValue(0);
  const [drag, setDrag] = useState(false);
  const closed = d.state === 'closed';
  const end = TRACK - KNOB - 4;

  const release = () => {
    setDrag(false);
    const done = x.get() >= end - 3;
    animate(x, 0, { type: 'spring', stiffness: 500, damping: 32 });
    if (done && !busy) onComplete();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!busy) onComplete();
    }
  };
  return (
    <button type="button" className={`btn slide ${className}`} aria-disabled={busy} aria-label={t(closed ? 'garage.slideOpen' : 'garage.slideClose', { title })} onKeyDown={key} onClick={(e) => e.preventDefault()}>
      <span className="ms flex-none" aria-hidden="true">garage</span>
      <span className="truncate min-w-0 flex-1 text-left font-semibold">{title}</span>
      <span className={`trk flex-none${drag ? ' drag' : ''}`} aria-hidden="true" style={{ width: TRACK }}>
        <motion.i
          style={{ x }} drag={busy ? false : 'x'} dragConstraints={{ left: 0, right: end }} dragElastic={0.05} dragMomentum={false}
          onDragStart={() => setDrag(true)} onDragEnd={release} onPointerDown={(e: React.PointerEvent) => e.stopPropagation()} whileTap={{ scale: 1.1 }}
        >
          <span className="ms" aria-hidden="true">{closed ? 'lock' : 'lock_open'}</span>
        </motion.i>
      </span>
    </button>
  );
}
