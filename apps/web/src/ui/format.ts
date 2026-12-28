import i18n, { INTL_LOCALE, DEFAULT_LANGUAGE, isLanguage } from '../i18n';

/** Intl code of the active language (outside React). */
const locale = () => INTL_LOCALE[isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE];

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
export function fmtBytes(n: number, digits = 1): string {
  let i = 0;
  while (n >= 1000 && i < UNITS.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n.toLocaleString(locale(), { maximumFractionDigits: i ? digits : 0 })} ${UNITS[i]}`;
}
export const fmtBps = (n: number) => `${fmtBytes(n)}/s`;
export const fmtPct = (n: number) => `${Math.round(n)}%`;
export function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? i18n.t('ui:format.days', { count: d }) : i18n.t('ui:format.hours', { count: h });
}
export const fmtDate = (t: number) => new Date(t).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Tokens with thousands separator (thin space in Spanish, comma in English): 13 760. */
export const fmtTokens = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, i18n.language === 'es' ? ' ' : ',');
