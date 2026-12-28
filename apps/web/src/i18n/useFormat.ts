import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { INTL_LOCALE, isLanguage, DEFAULT_LANGUAGE } from './index';

type When = number | Date;

/**
 * Dates, times and numbers according to the active language (Intl). Use this instead of a bare `toLocaleString('es-ES')`.
 *
 *   const f = useFormat();
 *   f.dateTime(ts)        // "22 Oct, 14:05" / "22 oct, 14:05"
 *   f.number(1234.5)      // "1,234.5" / "1234,5"
 */
export function useFormat() {
  const { i18n } = useTranslation();
  const lang = isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;
  return useMemo(() => {
    const locale = INTL_LOCALE[lang];
    const fmt = (opts: Intl.DateTimeFormatOptions) => (v: When) => new Intl.DateTimeFormat(locale, opts).format(v);
    return {
      lang,
      locale,
      /** 22 Oct 2026 */
      date: fmt({ day: 'numeric', month: 'short', year: 'numeric' }),
      /** 14:05 */
      time: fmt({ hour: '2-digit', minute: '2-digit' }),
      /** 22 Oct, 14:05 */
      dateTime: fmt({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
      /** Custom Intl options. */
      dateWith: (v: When, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, opts).format(v),
      number: (v: number, opts?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, opts).format(v),
      /** 0.42 → "42%" */
      percent: (v: number, opts?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, ...opts }).format(v),
      /** relative(-2, 'hour') → "2 hours ago" / "hace 2 horas" */
      relative: (v: number, unit: Intl.RelativeTimeFormatUnit) => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(v, unit),
    };
  }, [lang]);
}
