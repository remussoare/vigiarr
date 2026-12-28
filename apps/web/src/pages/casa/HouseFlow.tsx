import { useTranslation } from 'react-i18next';
import type { EnergyNow } from './types';
import { pct, power } from './format';

const NONE: EnergyNow['active'] = { pvToInv: false, batToInv: false, invToBat: false, gridToInv: false, invToGrid: false, invToHome: false, invToEv: false };

/**
 * Drawing of the house with the flows (SVG from the approved sketch).
 * Each line gets the `on` class only when energy flows (more than 20 W); with `prefers-reduced-motion` it does not move but keeps its color.
 * Lines: panels → inverter, battery ↔ inverter, grid ↔ inverter, inverter → house, inverter → charger → car.
 */
export function HouseFlow({ now, evConfigured }: { now?: EnergyNow; evConfigured: boolean }) {
  const { t } = useTranslation('energy');
  const on = now?.active ?? NONE;
  const bat = now?.batW ?? null;
  const grid = now?.gridW ?? null;
  const batText = bat == null ? t('flow.noData') : on.batToInv ? t('flow.batDischarging', { power: power(bat) }) : on.invToBat ? t('flow.batCharging', { power: power(-bat) }) : t('flow.idle');
  const gridText = grid == null ? t('flow.noData') : on.gridToInv ? t('flow.buying') : on.invToGrid ? t('flow.selling') : t('flow.gridIdle');
  const evText = !evConfigured ? t('flow.noCharger') : on.invToEv ? t('flow.charging') : t('flow.notConnected');
  return (
    <div className="hw">
      <svg viewBox="0 0 760 420" className="hsvg" role="img" aria-label={t('flow.svgAria')}>
        <defs>
          <linearGradient id="wallF" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--h-wall-f1, #2a2433)" />
            <stop offset="1" stopColor="var(--h-wall-f2, #1c1824)" />
          </linearGradient>
          <linearGradient id="wallS" x1="0" x2="1">
            <stop offset="0" stopColor="var(--h-wall-s1, #231e2b)" />
            <stop offset="1" stopColor="var(--h-wall-s2, #17141d)" />
          </linearGradient>
          <radialGradient id="win" cx=".5" cy=".5" r=".7">
            <stop offset="0" stopColor="#ffd27a" />
            <stop offset="1" stopColor="#e48a2c" />
          </radialGradient>
          <radialGradient id="ground" cx=".5" cy=".5" r=".5">
            <stop offset="0" stopColor="var(--h-ground-1, rgba(167,139,250,.18))" />
            <stop offset="1" stopColor="var(--h-ground-2, rgba(167,139,250,0))" />
          </radialGradient>
        </defs>
        <ellipse cx="400" cy="372" rx="320" ry="40" fill="url(#ground)"/>
        {/* garage annex */}
        <path d="M150 250 L270 290 L270 360 L150 322 Z" fill="url(#wallF)" stroke="var(--h-stroke, rgba(255,255,255,.12))" />
        <path d="M150 250 L270 290 L300 270 L182 232 Z" fill="var(--h-groof, #2f2938)" stroke="var(--h-stroke, rgba(255,255,255,.1))" />
        <path d="M170 278 L250 305 L250 350 L170 324 Z" fill="var(--h-gdoor, #14111a)" stroke="var(--h-stroke, rgba(255,255,255,.12))" />
        <path d="M170 286 L250 313" stroke="var(--h-gdoor-line, rgba(255,255,255,.07))" />
        <path d="M170 294 L250 321" stroke="var(--h-gdoor-line, rgba(255,255,255,.07))" />
        <path d="M170 302 L250 329" stroke="var(--h-gdoor-line, rgba(255,255,255,.07))" />
        <path d="M170 310 L250 337" stroke="var(--h-gdoor-line, rgba(255,255,255,.07))" />
        <path d="M170 318 L250 345" stroke="var(--h-gdoor-line, rgba(255,255,255,.07))" />
        {/* facade */}
        <path d="M270 200 L430 255 L430 370 L270 316 Z" fill="url(#wallF)" stroke="var(--h-stroke, rgba(255,255,255,.14))" />
        <path d="M430 255 L600 190 L600 300 L430 370 Z" fill="url(#wallS)" stroke="var(--h-stroke, rgba(255,255,255,.12))" />
        <path d="M270 200 L350 120 L430 255 Z" fill="var(--h-gable, #26212e)" stroke="var(--h-stroke, rgba(255,255,255,.14))" />
        {/* roof */}
        <path d="M350 120 L520 58 L600 190 L430 255 Z" fill="var(--h-roof, #332c3d)" stroke="var(--h-stroke, rgba(255,255,255,.16))" />
        <g className="panels"><path d="M398 150 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M424 159 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M450 168 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M476 177 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M412 140 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M438 149 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M464 158 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M490 167 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M426 130 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M452 139 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M478 148 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M504 157 l24 8 l14 -10 l-24 -8z" className="cell"/></g><g className="panels"><path d="M472 122 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M498 131 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M524 140 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M550 149 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M486 112 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M512 121 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M538 130 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M564 139 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M500 102 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M526 111 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M552 120 l24 8 l14 -10 l-24 -8z" className="cell"/><path d="M578 129 l24 8 l14 -10 l-24 -8z" className="cell"/></g>
        <circle cx="452" cy="148" r="11" className="pin"/><text x="452" y="152" className="pint">1</text><circle cx="528" cy="120" r="11" className="pin"/><text x="528" y="124" className="pint">2</text>
        {/* door and windows */}
        <path d="M330 272 L362 283 L362 345 L330 334 Z" fill="var(--h-door, #3a2a22)" stroke="var(--h-stroke, rgba(255,255,255,.12))"/>
        <path d="M460 268 L520 245 L520 300 L460 323 Z" fill="url(#win)" opacity=".95"/><path d="M540 238 L580 223 L580 270 L540 285 Z" fill="url(#win)" opacity=".8"/>
        {/* inverter and battery */}
        <rect x="282" y="226" width="26" height="34" rx="4" className="box"/><text x="295" y="247" className="boxt">INV</text>
        <rect x="253" y="318" width="15" height="34" rx="3" className="box"/><rect x="256" y="336" width="9" height="11" rx="2" fill="#4ade80" opacity=".75"/><text x="260.5" y="331" className="boxt">BAT</text>
        {/* grid tower */}
        <path d="M70 360 L90 240 L110 360 M78 300 H102 M82 270 H98 M74 330 H106" className="pole"/>
        {/* flows */}
        <path d="M452 160 C430 190 330 200 308 236" data-flow="pvToInv" className={`flow amb${on.pvToInv ? ' on' : ''}`} /><path d="M528 132 C500 180 350 190 308 240" data-flow="pvToInv" className={`flow amb${on.pvToInv ? ' on' : ''}`} />
        <path d="M261 318 C263 292 270 268 283 256" data-flow="batToInv" className={`flow grn${on.batToInv ? ' on' : ''}`} />
        <path d="M261 318 C263 292 270 268 283 256" data-flow="invToBat" className={`flow grn rev${on.invToBat ? ' on' : ''}`} />
        <path d="M308 240 C400 236 500 228 558 252" data-flow="invToHome" className={`flow sky${on.invToHome ? ' on' : ''}`} />
        <path d="M104 246 C170 222 240 226 282 236" data-flow="gridToInv" className={`flow gry${on.gridToInv ? ' on' : ''}`} />
        <path d="M104 246 C170 222 240 226 282 236" data-flow="invToGrid" className={`flow gry rev${on.invToGrid ? ' on' : ''}`} />
        {/* charger and car */}
        <rect x="433" y="306" width="14" height="24" rx="3" className="box"/><text x="440" y="321" className="boxt">EV</text>
        <path d="M308 256 C360 296 400 312 433 316" data-flow="invToEv" className={`flow gry${on.invToEv ? ' on' : ''}`} />
        <path d="M441 330 C446 356 470 372 506 374" data-flow="invToEv" className={`flow gry${on.invToEv ? ' on' : ''}`} />
        <g className="suv">
        <path d="M506 404 L506 370 Q506 361 513 357 L523 327 Q527 318 537 318 L585 318 Q595 318 599 327 L609 357 Q616 361 616 370 L616 404 Z" className="car"/>
        <path d="M529 353 L537 327 L585 327 L593 353 Z" className="carw"/>
        <path d="M534 313 H588" className="rail"/><path d="M506 351 l-9 -4 v8 z M616 351 l9 -4 v8 z" className="car"/>
        <rect x="511" y="364" width="20" height="7" rx="3" className="lamp"/><rect x="591" y="364" width="20" height="7" rx="3" className="lamp"/>
        <rect x="539" y="366" width="44" height="13" rx="3" className="grille"/><path d="M509 388 H613" className="line"/>
        <rect x="511" y="402" width="17" height="11" rx="3" className="tyre"/><rect x="594" y="402" width="17" height="11" rx="3" className="tyre"/>
        </g>
      </svg>
      <div className="hl sol l" style={{ left: '78%', top: '3%' }}><span className="k">{t('flow.solar')}</span><b>{power(now?.pvW)}</b><small>PV1 {power(now?.pv1W)} · PV2 {power(now?.pv2W)}</small></div>
      <div className="hl inv" aria-label={t('flow.inverterAria', { power: power(now?.invW) })}><b>{power(now?.invW)}</b></div>
      <div className="hl home l" style={{ left: '81%', top: '44%' }}><span className="k">{t('flow.home')}</span><b>{power(now?.loadW)}</b><small>{t('flow.consumptionNow')}</small></div>
      <div className="hl off l" style={{ left: '2%', top: '36%' }}><span className="k">{t('flow.grid')}</span><b>{power(grid == null ? null : Math.abs(grid))}</b><small>{gridText}</small></div>
      <div className="hl bat l" style={{ left: '24%', top: '86%' }}><span className="k">{t('flow.battery')}</span><b>{pct(now?.batSoc)}</b><small>{batText}</small></div>
      <div className="hl off r" style={{ left: '99%', top: '74%' }}><span className="k">{t('flow.car')}</span><b>{power(evConfigured ? (now?.evW ?? null) : null)}</b><small>{evText}</small></div>
    </div>
  );
}
