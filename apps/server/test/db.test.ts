import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';

describe('openDb', () => {
  it('creates all the tables', () => {
    const db = openDb(':memory:');
    const rows = db.$client.prepare("select name from sqlite_master where type='table'").all() as { name: string }[];
    const names = rows.map((r) => r.name);
    for (const t of ['users', 'sessions', 'connections', 'settings', 'audit_log', 'login_attempts']) expect(names).toContain(t);
  });

  it('migration 0005 creates the projects table with the required columns', () => {
    const db = openDb(':memory:');
    const cols = db.$client.pragma('table_info(projects)') as { name: string; type: string; pk: number }[];
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('name');
    expect(colNames).toContain('display_name');
    expect(colNames).toContain('path');
    expect(colNames).toContain('compose_project_name');
    expect(colNames).toContain('compose_file');
    expect(colNames).toContain('created_at');
    expect(colNames).toContain('updated_at');
    const pk = cols.find((c) => c.pk === 1);
    expect(pk?.name).toBe('id');
  });
});

