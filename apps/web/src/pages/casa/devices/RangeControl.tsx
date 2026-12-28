import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'motion/react';

const KNOB = 56; // thumb sized for a finger (wide enough to fit the value)
const SEND_AFTER = 600; // ms without touching before sending the value

/**
 * Wide track for the finger with − / + on the sides.
 * The thumb can be dragged (motion), the track tapped, or − / + and the keyboard arrows used.
 * The value is sent only once when the touch ends and is kept until the new value arrives from Home Assistant.
 */
export function RangeControl({ value, rest, min, max, step, label, format, onCommit, disabled, tone = 'acc', minusLabel, plusLabel }: {
  /** Current value; null if none (the thumb stays at `rest` and shows "—"). */
  value: number | null;
  /** Where the thumb rests without a value, and where − / + start from (e.g. the current temperature). */
  rest?: number | null;
  min: number;
  max: number;
  step: number;
  /** Name of the control for screen readers ("Target temperature of Heating"). */
  label: string;
  format: (v: number | null) => string;
  onCommit: (v: number) => void;
  disabled?: boolean;
  tone?: 'acc' | 'home';
  minusLabel: string;
  plusLabel: string;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const x = useMotionValue(0);
  const fill = useTransform(x, (v) => v + KNOB / 2);
  const dragging = useRef(false);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // The sent value stays until Home Assistant confirms the new one.
  useEffect(() => setPending(null), [value]);

  const shown = pending ?? value;
  const span = Math.max(0, width - KNOB);
  const snap = (v: number) => Math.max(min, Math.min(max, Math.round(v / step) * step));
  const toX = (v: number | null) => (((v ?? rest ?? (min + max) / 2) - min) / (max - min || 1)) * span;
  const fromX = (px: number) => snap(min + (Math.max(0, Math.min(span, px)) / (span || 1)) * (max - min));

  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Positions the thumb with a spring when the value changes from outside (or after − / +).
  useEffect(() => {
    if (dragging.current) return;
    const a = animate(x, toX(shown), { type: 'spring', stiffness: 500, damping: 40 });
    return () => a.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, span]);

  const set = (v: number) => {
    setPending(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onCommit(v), SEND_AFTER);
  };
  const base = shown ?? rest ?? (min + max) / 2;
  const bump = (dir: 1 | -1) => set(shown == null ? snap(dir > 0 ? Math.ceil(base / step) * step : Math.floor(base / step) * step) : snap(shown + dir * step));
  const key = (e: KeyboardEvent) => {
    const k: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
    if (e.key in k) {
      e.preventDefault();
      bump(k[e.key] as 1 | -1);
    } else if (e.key === 'Home') set(min);
    else if (e.key === 'End') set(max);
  };
  // Tapping the track moves the thumb to that point.
  const tap = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    set(fromX(e.clientX - r.left - KNOB / 2));
  };

  return (
    <div className={`rc ${tone}${disabled ? ' off' : ''}`}>
      <motion.button type="button" className="pm" aria-label={minusLabel} disabled={disabled || (shown != null && shown <= min)} onClick={() => bump(-1)} whileTap={{ scale: 0.9 }}>
        <span className="ms" aria-hidden="true">remove</span>
      </motion.button>
      <div ref={track} className="rtrack" onPointerDown={tap}>
        <motion.div className="rfill" style={{ width: fill }} aria-hidden="true" />
        <motion.div
          className="rknob" role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-disabled={disabled || undefined}
          aria-valuemin={min} aria-valuemax={max} aria-valuenow={shown ?? undefined} aria-valuetext={format(shown)}
          style={{ x }} drag={disabled ? false : 'x'} dragConstraints={{ left: 0, right: span }} dragElastic={0} dragMomentum={false}
          onDragStart={() => { dragging.current = true; }}
          onDrag={() => setPending(fromX(x.get()))}
          onDragEnd={() => { dragging.current = false; set(fromX(x.get())); }}
          whileTap={{ scale: 1.08 }} onKeyDown={key}
        >
          <span>{format(shown)}</span>
        </motion.div>
      </div>
      <motion.button type="button" className="pm" aria-label={plusLabel} disabled={disabled || (shown != null && shown >= max)} onClick={() => bump(1)} whileTap={{ scale: 0.9 }}>
        <span className="ms" aria-hidden="true">add</span>
      </motion.button>
    </div>
  );
}
