import { Trans, useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { useFormat } from '../../i18n/useFormat';
import type { EnergyBattery, EnergyDay, EnergyEv, EnergyNow, EnergyTemps, EnergyWeek } from './types';
import { dash, dayShort, eur, hhmm, kwh, num, pct, power } from './format';

const Seg = ({ children }: { children: React.ReactNode }) => <div className="seg">{children}</div>;

/** "Where today's energy came from": stacked bar panels / battery / grid. */
export function OriginPane({ day }: { day?: EnergyDay }) {
  const { t } = useTranslation('energy');
  const o = day?.origin;
  const total = o ? o.sun + o.battery + o.grid : 0;
  const own = day?.selfSufficiency;
  const w = (v: number) => `${total > 0 ? (v / total) * 100 : 0}%`;
  return (
    <section className="pane" aria-label={t('origin.title')}>
      <div className="ph"><h2>{t('origin.title')}</h2><b className="num">{own == null ? dash : t('origin.own', { value: Math.round(own * 100) })}</b></div>
      {o && total > 0 ? (
        <>
          <div className="stack" role="img" aria-label={t('origin.stackAria', { sun: num(o.sun), battery: num(o.battery), grid: num(o.grid) })}>
            {o.sun > 0 && <i style={{ width: w(o.sun) }} className="s">{t('origin.sun', { value: num(o.sun) })}</i>}
            {o.battery > 0 && <i style={{ width: w(o.battery) }} className="b">{t('origin.battery', { value: num(o.battery) })}</i>}
            {o.grid > 0 && <i style={{ width: w(o.grid) }} className="r">{t('origin.grid', { value: num(o.grid) })}</i>}
          </div>
          <p className="note">{t('origin.note', { load: num(o.loadKwh), own: num(o.sun + o.battery), grid: num(o.grid) })}</p>
        </>
      ) : (
        <p className="note">{t('origin.empty')}</p>
      )}
    </section>
  );
}

/** "Last 7 days": PV1 and PV2 stacked next to consumption. A day without data is left as a gap. */
export function WeekPane({ week }: { week?: EnergyWeek }) {
  const { t } = useTranslation('energy');
  const days = week?.days ?? [];
  const max = Math.max(1, ...days.flatMap((d) => [(d.pv1 ?? 0) + (d.pv2 ?? 0), d.load ?? 0]));
  const h = (v: number | null) => (v == null ? 0 : (v / max) * 97);
  return (
    <section className="pane" aria-label={t('week.title')}>
      <div className="ph"><h2>{t('week.title')}</h2><span className="lg"><i className="p1" />PV1 <i className="p2" />PV2 <i className="cs" />{t('week.consumption')}</span></div>
      <div className="bars">
        {days.map((d, i) => (
          <div key={d.date} className="bd" title={t('week.dayTitle', { date: d.date, pv1: num(d.pv1), pv2: num(d.pv2), load: num(d.load) })}>
            <div className="st">{d.pv1 != null && <i className="p1" style={{ height: `${h(d.pv1)}%` }} />}{d.pv2 != null && <i className="p2" style={{ height: `${h(d.pv2)}%` }} />}</div>
            <div className="st">{d.load != null && <i className="cs" style={{ height: `${h(d.load)}%` }} />}</div>
            <span>{i === days.length - 1 ? t('week.today') : dayShort(d.ts)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** "Today" table. */
export function TodayPane({ now, day, temps }: { now?: EnergyNow; day?: EnergyDay; temps?: EnergyTemps }) {
  const { t } = useTranslation('energy');
  const tempOf = (k: string) => temps?.series.find((s) => s.key === k)?.now ?? null;
  const solarKwh = day?.consumption != null && day.bought != null ? Math.max(0, day.consumption - day.bought) : null;
  const hasSurplus = (day?.surplusIncome ?? 0) > 0 && day?.netCost != null;
  const boughtNote = hasSurplus
    ? t('today.boughtNoteNet', { cost: eur(day?.cost), net: eur(day?.netCost), sold: kwh(day?.sold), income: eur(day?.surplusIncome) })
    : t('today.boughtNote', { cost: eur(day?.cost), sold: kwh(day?.sold) });
  const savingNote = hasSurplus
    ? t('today.savingNoteSurplus', { kwh: num(solarKwh), price: day ? num(day.price, 2) : dash, income: eur(day?.surplusIncome) })
    : day?.buyPriceDynamic
    ? t('today.savingNoteDynamic', { kwh: num(solarKwh), price: num(day.price, 3) })
    : t('today.savingNote', { kwh: num(solarKwh), price: day ? num(day.price, 2) : dash });
  const row = (label: string, value: string, note: string) => (
    <tr><th scope="row">{label}</th><td className="num">{value}</td><td>{note}</td></tr>
  );
  const deg = (v: number | null) => (v == null ? dash : `${num(v)} °C`);
  return (
    <section className="pane" aria-label={t('today.title')}>
      <div className="ph"><h2>{t('today.title')}</h2></div>
      <table className="led">
        <tbody>
          {row(t('today.production'), kwh(day?.production), `PV1 ${num(day?.pv1)} · PV2 ${num(day?.pv2)}`)}
          {row(t('today.consumption'), kwh(day?.consumption), t('today.homeNow', { power: power(now?.loadW) }))}
          {row(t('today.bought'), kwh(day?.bought), boughtNote)}
          {row(t('today.saving'), eur(day?.saving), savingNote)}
          {row(t('today.battery'), day?.batteryIn == null && day?.batteryOut == null ? dash : `+${num(day?.batteryIn)} / −${num(day?.batteryOut)} kWh`, t('today.batteryNote', { temp: deg(tempOf('battery')) }))}
          {row(t('today.inverter'), power(now?.invW), t('today.inverterNote', { kwh: kwh(day?.inverterKwh), ac: deg(tempOf('inverterAc')), dc: deg(tempOf('inverterDc')) }))}
        </tbody>
      </table>
    </section>
  );
}

/** "Consuming now": devices with a meter + "Rest of the house". */
export function NowPane({ now }: { now?: EnergyNow }) {
  const { t } = useTranslation('energy');
  const consumers = now?.consumers ?? [];
  const scale = Math.max(now?.loadW ?? 0, now?.restW ?? 0, ...consumers.map((c) => c.w));
  const bar = (w: number) => <span className="mb"><i style={{ width: `${scale > 0 && w > 0 ? Math.min(100, Math.max(2, (w / scale) * 100)) : 0}%` }} /></span>;
  return (
    <section className="pane" aria-label={t('now.title')}>
      <div className="ph"><h2>{t('now.title')}</h2><p className="note">{t('now.note')}</p></div>
      <table className="led">
        <tbody>
          <tr><th scope="row">{t('now.rest')}</th><td className="num">{power(now?.restW)}</td><td className="bar">{now?.restW != null && bar(now.restW)}</td></tr>
          {consumers.map((c) => (
            <tr key={c.id}><th scope="row">{c.name}</th><td className="num">{power(c.w)}</td><td className="bar">{bar(c.w)}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const X = (t: number, from: number, to: number) => Math.round(((t - from) / Math.max(1, to - from)) * 960);
function axisLabels(from: number, to: number) {
  return [0, 1, 2, 3].map((i) => (i === 0 ? '00:00' : hhmm(from + ((to - from) * i) / 4))).concat(i18n.t('energy:battery.now'));
}

/** "Battery today": level chart with the charging (green) and discharging (amber) segments. */
export function BatteryPane({ battery, day }: { battery?: EnergyBattery; day?: EnergyDay }) {
  const { t } = useTranslation('energy');
  const pts = (battery?.soc ?? []).filter((p): p is [number, number] => p[1] != null);
  const path = battery && pts.length ? pts.map(([t, v], i) => `${i ? 'L' : 'M'}${X(t, battery.from, battery.to)} ${Math.round(20 + (100 - v))}`).join(' ') : '';
  const charge = battery?.segments.filter((s) => s.kind === 'charge').sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  const dis = battery?.segments.filter((s) => s.kind === 'discharge').at(-1);
  const first = pts[0]?.[1];
  const last = pts.at(-1)?.[1];
  return (
    <section className="pane" aria-label={t('battery.title')}>
      <div className="ph">
        <h2>{t('battery.title')}</h2>
        <span className="lg">
          {charge && <><i className="cg" />{day?.batteryIn != null ? t('battery.chargingKwh', { from: hhmm(charge.from), to: hhmm(charge.to), kwh: num(day.batteryIn) }) : t('battery.charging', { from: hhmm(charge.from), to: hhmm(charge.to) })} </>}
          {dis && <><i className="dg" />{day?.batteryOut != null ? t('battery.dischargingKwh', { from: hhmm(dis.from), kwh: num(day.batteryOut) }) : t('battery.discharging', { from: hhmm(dis.from) })}</>}
        </span>
      </div>
      {battery && path ? (
        <>
          <svg viewBox="0 0 960 130" preserveAspectRatio="none" className="ch2" role="img" aria-label={t('battery.levelAria', { from: first == null ? dash : Math.round(first), to: last == null ? dash : Math.round(last) })}>
            {battery.segments.map((s) => <rect key={`${s.kind}${s.from}`} x={X(s.from, battery.from, battery.to)} width={Math.max(2, X(s.to, battery.from, battery.to) - X(s.from, battery.from, battery.to))} height="125" className={s.kind === 'charge' ? 'zc' : 'zd'} />)}
            <path d={path} className="soc" />
          </svg>
          <div className="ax">{axisLabels(battery.from, battery.to).map((l, i) => <span key={i}>{l}</span>)}</div>
        </>
      ) : (
        <p className="note">{t('battery.empty')}</p>
      )}
    </section>
  );
}

const TEMP_CLASS: Record<string, string> = { inverterDc: 'td', inverterAc: 'ta', battery: 'tb' };

/** "Temperatures": inverter (AC and DC) and battery. Those not mapped are omitted. */
export function TempsPane({ temps }: { temps?: EnergyTemps }) {
  const { t } = useTranslation('energy');
  const series = temps?.series ?? [];
  const vals = series.flatMap((s) => s.points.map((p) => p[1]).filter((v): v is number => v != null));
  const lo = vals.length ? Math.min(...vals) : 0;
  const hi = vals.length ? Math.max(...vals) : 1;
  const y = (v: number) => Math.round(90 - ((v - lo) / Math.max(1, hi - lo)) * 75);
  return (
    <section className="pane" aria-label={t('temps.title')}>
      <div className="ph">
        <h2>{t('temps.title')}</h2>
        <span className="lg">{[...series].sort((a, b) => (a.key === 'inverterDc' ? -1 : b.key === 'inverterDc' ? 1 : 0)).map((s) => <span key={s.key}><i className={TEMP_CLASS[s.key]} />{t('temps.max', { name: t(`temps.names.${s.key}`, { defaultValue: s.key }), value: s.max == null ? dash : `${Math.round(s.max)} °C` })} </span>)}</span>
      </div>
      {temps && series.length ? (
        <>
          <svg viewBox="0 0 960 100" preserveAspectRatio="none" className="ch2" role="img" aria-label={t('temps.svgAria')}>
            {series.map((s) => {
              const p = s.points.filter((q): q is [number, number] => q[1] != null);
              return p.length ? <path key={s.key} d={p.map(([t, v], i) => `${i ? 'L' : 'M'}${X(t, temps.from, temps.to)} ${y(v)}`).join(' ')} className={`tl ${TEMP_CLASS[s.key]}`} /> : null;
            })}
          </svg>
          <div className="ax">{axisLabels(temps.from, temps.to).map((l, i) => <span key={i}>{i === 0 ? hhmm(temps.from) : l}</span>)}</div>
        </>
      ) : (
        <p className="note">{t('temps.empty')}</p>
      )}
    </section>
  );
}

/** "Car charging": session report; empty and explained while there is no charger. */
export function EvPane({ ev, range, onRange }: { ev?: EnergyEv; range: 'month' | 'year'; onRange: (r: 'month' | 'year') => void }) {
  const { t } = useTranslation('energy');
  const fmt = useFormat();
  const day = (ms: number) => fmt.dateWith(ms, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  return (
    <section className="pane" aria-label={t('ev.title')}>
      <div className="ph">
        <h2>{t('ev.title')}</h2>
        {ev?.configured && (
          <Seg>
            <button type="button" className={range === 'month' ? 'on' : ''} aria-pressed={range === 'month'} onClick={() => onRange('month')}>{t('ev.month')}</button>
            <button type="button" className={range === 'year' ? 'on' : ''} aria-pressed={range === 'year'} onClick={() => onRange('year')}>{t('ev.year')}</button>
          </Seg>
        )}
      </div>
      {!ev || !ev.configured ? (
        <p className="note">{t('ev.noCharger')}</p>
      ) : ev.sessions.length === 0 ? (
        <p className="note">{t('ev.noSessions')}</p>
      ) : (
        <>
          <p className="sum"><Trans t={t} i18nKey="ev.summary" count={ev.sessions.length} values={{ kwh: kwh(ev.total.kwh, 0), solar: pct(ev.total.solarPct), cost: eur(ev.total.cost), saving: eur(ev.total.saving) }} components={{ b: <b className="num" /> }} /></p>
          <table className="evt">
            <thead><tr><th>{t('ev.day')}</th><th>{t('ev.schedule')}</th><th className="num">{t('ev.energy')}</th><th>{t('ev.origin')}</th><th className="num">{t('ev.cost')}</th></tr></thead>
            <tbody>
              {ev.sessions.map((s) => (
                <tr key={s.from}>
                  <td>{day(s.from)}</td><td className="h">{hhmm(s.from)}–{hhmm(s.to)}</td><td className="num">{kwh(s.kwh)}</td>
                  <td><span className="sb"><i style={{ width: `${s.solarPct}%` }} /></span>{t('ev.solarPct', { value: s.solarPct })}</td><td className="num">{eur(s.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
