import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

export function openDb(file: string): Db {
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('cache_size = -16000');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema }) as Db;
  migrate(db, { migrationsFolder });
  try {
    sqlite.exec(`
      UPDATE users SET theme = 'nordic' WHERE theme IN ('perla', 'indigo', 'tesla', 'cristal');
      UPDATE settings SET value = '"nordic"' WHERE key = 'defaultTheme' AND value IN ('"perla"', '"indigo"', '"tesla"', '"cristal"');
      CREATE INDEX IF NOT EXISTS idx_onvif_events_created_at ON onvif_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_onvif_events_camera_created ON onvif_events(camera_id, created_at DESC);
    `);
  } catch {
    /* ignore */
  }
  return db;
}
