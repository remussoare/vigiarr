import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateSmart, parseGlancesSmart, type SmartReading } from '../src/server/glances/smart.js';
import { openDb } from '../src/db/index.js';

const base: SmartReading = { device: 'sda', model: 'WD', passed: true, tempC: 34, powerOnHours: 100, reallocated: 0, pending: 0, uncorrectable: 0 };

describe('SMART', () => {
  it('reads the Glances smart plugin format', () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/glances/smart.json'), 'utf8'));
    const r = parseGlancesSmart(raw);
    expect(r.find((x) => x.device === 'sdb')).toMatchObject({ model: 'WDC WD120EFBX-68B0EN0', reallocated: 8, powerOnHours: 21428, tempC: 36, pending: 0 });
    expect(parseGlancesSmart(null)).toEqual([]);
  });
  it('traffic light', () => {
    const db = openDb(':memory:');
    const lvl = (r: Partial<SmartReading>, dev: string) => evaluateSmart(db, [{ ...base, ...r, device: dev }], 1)[0];
    expect(lvl({}, 'a').level).toBe('ok');
    expect(lvl({ reallocated: 8 }, 'b')).toMatchObject({ level: 'vigilar', reasons: ['8 reallocated sectors'] });
    expect(lvl({ pending: 1 }, 'c').level).toBe('fallo');
    expect(lvl({ uncorrectable: 2 }, 'd').level).toBe('fallo');
    expect(lvl({ passed: false }, 'e').level).toBe('fallo');
    expect(lvl({ tempC: 56 }, 'f')).toMatchObject({ level: 'vigilar', reasons: ['temperature 56 °C'] });
  });
  it('detects counters that go up', () => {
    const db = openDb(':memory:');
    evaluateSmart(db, [{ ...base, reallocated: 2 }], 1);
    const [h] = evaluateSmart(db, [{ ...base, reallocated: 8 }], 2);
    expect(h.reasons).toContain('8 reallocated sectors (was 2)');
    expect(h.level).toBe('vigilar');
  });
});
