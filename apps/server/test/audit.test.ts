import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { logAudit, listAudit } from '../src/audit/log.js';

describe('audit', () => {
  it('lists the most recent first, with details as an object', () => {
    const db = openDb(':memory:');
    let t = 1000;
    const clock = () => t++;
    logAudit(db, { userId: 1, action: 'user.create', target: 'user:2', details: { role: 'family' } }, clock);
    logAudit(db, { userId: 1, action: 'user.update', target: 'user:2' }, clock);
    logAudit(db, { userId: null, action: 'setting.save', target: 'mediaServer', details: { value: 'jellyfin' } }, clock);
    const rows = listAudit(db, { limit: 2 });
    expect(rows.map((r) => r.action)).toEqual(['setting.save', 'user.update']);
    expect(rows[0].details).toEqual({ value: 'jellyfin' });
    expect(rows[0].userId).toBeNull();
  });
});
