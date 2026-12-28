import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../src/i18n/index.js';
import { formatDayLabel, formatReleaseDate, formatRelativeTime, isReleased, isTodayDate, queueProblem } from '../src/media/adapters/types.js';
import { describeReasons, jobLabel, reasonLabel } from '../src/media/cleanuparr-watch.js';

afterEach(() => setLanguage('en'));

describe('media texts in the panel language', () => {
  it('English by default', () => {
    const today = new Date();
    expect(formatDayLabel(today.toISOString())).toMatch(/^Today \d+ [A-Z][a-z]{2}$/);
    expect(formatRelativeTime(Date.now() - 3 * 3600_000)).toBe('Added 3 h ago');
    expect(formatReleaseDate('2001-01-01')).toMatch(/^Released 1 Jan$/);
    expect(jobLabel('QueueCleaner')).toBe('queue cleaner');
  });

  it('Spanish with setLanguage("es")', () => {
    setLanguage('es');
    expect(formatDayLabel(new Date().toISOString())).toMatch(/^Hoy \d+ /);
    expect(formatRelativeTime(Date.now() - 3 * 3600_000)).toBe('Añadido hace 3 h');
    expect(formatReleaseDate('2001-01-01')).toBe('Estrenado 1 Ene');
    expect(reasonLabel('AtLeastOneFileBlocked', true)).toBe('contienen archivos bloqueados');
    expect(describeReasons([{ key: 'AtLeastOneFileBlocked', label: '', count: 3 }, { key: 'Stalled', label: '', count: 1 }])).toBe('3 contienen archivos bloqueados, 1 atascada');
    expect(queueProblem({ trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', statusMessages: [{ messages: ['Not an upgrade for existing file'] }] }, 'radarr')?.message)
      .toBe('Importación bloqueada: no mejora el archivo que ya tienes');
  });

  it('structured fields that do not depend on the text', () => {
    expect(isTodayDate(new Date().toISOString())).toBe(true);
    expect(isTodayDate('2001-01-01')).toBe(false);
    expect(isReleased('2001-01-01')).toBe(true);
    expect(isReleased('2999-01-01')).toBe(false);
    expect(isReleased(undefined)).toBeUndefined();
  });
});
