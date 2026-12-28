import i18n, { INTL_LOCALE, isLanguage, DEFAULT_LANGUAGE } from '../../i18n';

export interface Schedule {
  smartShort: 'off' | 'daily';
  smartLong: 'off' | 'weekly' | 'monthly';
  raidCheck: 'off' | 'monthly';
  hour: number;
  weekday: number;
}

/** Name of the weekday (0 = Sunday) in the active language. */
export function weekdayName(day: number): string {
  const lang = isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;
  return new Intl.DateTimeFormat(INTL_LOCALE[lang], { weekday: 'long' }).format(new Date(2023, 0, 1 + day));
}

function label(d: Date, now: Date): string {
  const t = `${d.getHours()}:00`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  if (diff === 0) return i18n.t('disks:when.today', { time: t });
  if (diff === 1) return i18n.t('disks:when.tomorrow', { time: t });
  if (diff < 7) return `${weekdayName(d.getDay())} ${t}`;
  return `${d.getDate()}/${d.getMonth() + 1} ${t}`;
}

/** Next date with hour `hour` that satisfies `ok`, from now (including today if it has not passed yet). */
function next(now: Date, hour: number, ok: (d: Date) => boolean): Date {
  for (let i = 0; i < 62; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hour, 0, 0, 0);
    if (d.getTime() > now.getTime() && ok(d)) return d;
  }
  return new Date(now.getTime() + 86_400_000);
}

/** When the next scheduled tests are due ("today 3:00", "Sunday 3:00"…). There is no short form for the long day name. */
export function nextRuns(s: Schedule, now = new Date()): { short: string | null; long: string | null } {
  const isLongDay = (d: Date) =>
    (s.smartLong === 'weekly' && d.getDay() === s.weekday) || (s.smartLong === 'monthly' && d.getDay() === s.weekday && d.getDate() <= 7);
  const long = s.smartLong === 'off' ? null : next(now, s.hour, isLongDay);
  const short = s.smartShort === 'off' ? null : next(now, s.hour, (d) => !isLongDay(d));
  return { short: short && label(short, now), long: long && label(long, now) };
}
