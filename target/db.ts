import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/** Domain describing the seeded storefront. In-memory, rebuilt from the committed seed on boot. */
export function openDatabase(): Database.Database {
  const seed = readFileSync(join(here, 'seed.sql'), 'utf8');
  const db = new Database(':memory:');
  db.pragma('journal_mode = MEMORY');
  db.exec(seed);
  return db;
}
