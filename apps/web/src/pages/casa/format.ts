import i18n, { INTL_LOCALE, DEFAULT_LANGUAGE, isLanguage } from '../../i18n';

/** Intl code of the active language (these functions are also used outside React). */
const locale = () => INTL_LOCALE[isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE];
export const nf = (n: number, min = 0, max = 1) => n.toLocaleString(locale(), { minimumFractionDigits: min, maximumFractionDigits: max });

export const dash = '—';
/** 22,2° / 29° (null → —) */
export const temp = (v: number | null | undefined) => (v == null ? dash : `${nf(v, 0, 1)}°`);
/** 0 W / 2,59 kW (null → —) */
export function power(w: number | null | undefined): string {
  if (w == null || !Number.isFinite(w)) return dash;
  const a = Math.abs(w);
  return a >= 1000 ? `${nf(w / 1000, 2, 2)} kW` : `${Math.round(w)} W`;
}
export const kwh = (v: number | null | undefined, d = 1) => (v == null ? dash : `${nf(v, d, d)} kWh`);
/** 42 % (es) / 42% (en) */
export const pct = (v: number | null | undefined) => (v == null ? dash : i18n.t('casa:fmt.percent', { value: Math.round(v) }));
/** 12,50 € (es) / €12.50 (en) */
export const eur = (v: number | null | undefined) => (v == null ? dash : i18n.t('casa:fmt.eur', { value: nf(v, 2, 2) }));
export const num = (v: number | null | undefined, d = 1) => (v == null ? dash : nf(v, d, d));

const CONDITION: Record<string, string> = {
  'clear-night': 'clear_night',
  sunny: 'wb_sunny',
  cloudy: 'cloud',
  partlycloudy: 'partly_cloudy_day',
  rainy: 'rainy',
  pouring: 'rainy',
  snowy: 'cloudy_snowing',
  'snowy-rainy': 'cloudy_snowing',
  fog: 'foggy',
  hail: 'weather_hail',
  lightning: 'thunderstorm',
  'lightning-rainy': 'thunderstorm',
  windy: 'air',
  'windy-variant': 'air',
  exceptional: 'warning',
};
/** [translated text, icon]; an unknown condition is shown as is. */
export const condition = (c: string): [string, string] => (c in CONDITION ? [i18n.t(`casa:weather.conditions.${c}`), CONDITION[c]] : [c, 'cloud']);

/** Viernes, 16 de octubre / Friday 16 October */
export function longDate(d = new Date()): string {
  return capitalize(new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(d));
}
export const dayShort = (ts: number) => capitalize(new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(ts).replace('.', ''));
export const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

export const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
