import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Device } from '../types';
import { lightIcon } from './icons';
import { SwitchTile } from './SwitchTile';
import { pct as fmtPct } from '../format';

const COLORS: { h: number; s: number; id: string; css: string }[] = [
  { h: 35, s: 35, id: 'warmWhite', css: 'hsl(35 90% 85%)' },
  { h: 50, s: 100, id: 'yellow', css: 'hsl(50 100% 55%)' },
  { h: 15, s: 100, id: 'orange', css: 'hsl(15 100% 55%)' },
  { h: 120, s: 80, id: 'green', css: 'hsl(120 70% 50%)' },
  { h: 210, s: 100, id: 'blue', css: 'hsl(210 100% 60%)' },
  { h: 280, s: 70, id: 'violet', css: 'hsl(280 70% 65%)' },
];

/** A light: tile with icon, name, state and dot (amber if on). Only if it supports brightness/color does it have controls. */
export function LightChip({ d, zone, tile, onToggle, onBrightness, onColor }: {
  d: Device;
  /** Zone name, under the name (Lights view). */
  zone?: string;
  /** Compact tile (Lights view). */
  tile?: boolean;
  onToggle: () => void;
  onBrightness?: (pct: number) => void;
  onColor?: (h: number, s: number) => void;
}) {
  const { t } = useTranslation('casa');
  const on = d.state === 'on';
  const extra = on && (d.caps.brightness || d.caps.color);
  const [local, setLocal] = useState<number | null>(null);
  const pct = local ?? d.attrs.brightnessPct ?? 100;
  const chip = (
    <SwitchTile icon={lightIcon(d.name, d.attrs.icon)} name={d.name} zone={zone} tile={tile} on={on} available={d.available} onToggle={onToggle} ariaLabel={t(on ? (zone ? 'light.ariaOnZone' : 'light.ariaOn') : (zone ? 'light.ariaOffZone' : 'light.ariaOff'), { name: d.name, zone })} />
  );
  if (!extra) return chip;
  return (
    <div className="lt-wrap on full">
      {chip}
      {d.caps.brightness && (
        <div className="bri">
          <input
            type="range" min={1} max={100} value={pct} aria-label={t('light.brightness', { name: d.name })}
            onChange={(e) => setLocal(Number(e.target.value))}
            onPointerUp={() => local != null && (onBrightness?.(local), setLocal(null))}
            onKeyUp={() => local != null && (onBrightness?.(local), setLocal(null))}
            onBlur={() => local != null && (onBrightness?.(local), setLocal(null))}
          />
          <small>{fmtPct(pct)}</small>
        </div>
      )}
      {d.caps.color && onColor && (
        <div className="colors" role="group" aria-label={t('light.color', { name: d.name })}>
          {COLORS.map((c) => (
            <button key={c.id} type="button" aria-label={t(`light.colors.${c.id}`)} title={t(`light.colors.${c.id}`)} style={{ background: c.css }} onClick={() => onColor(c.h, c.s)} />
          ))}
        </div>
      )}
    </div>
  );
}
