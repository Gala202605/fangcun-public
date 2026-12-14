// Repair the legacy local preview database using the checked-in migrations.
// This utility never connects to hosted D1 and requires an explicit local path.
import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

const root = realpathSync(new URL('../', import.meta.url));
const allowed = realpathSync(resolve(root, '.wrangler/state/v3/d1'));
if (!process.argv[2]) throw new Error('Pass the local project SQLite file path.');
const target = realpathSync(resolve(process.argv[2]));
const rel = relative(allowed, target);
if (rel.startsWith('..') || isAbsolute(rel) || !target.endsWith('.sqlite')) {
  throw new Error('Only this project’s local D1 SQLite files are allowed.');
}
const db = new DatabaseSync(target);
const statements = ['0010_left_sabra.sql', '0011_polite_senator_kelly.sql']
  .flatMap(file => readFileSync(resolve(root, 'drizzle', file), 'utf8').split('--> statement-breakpoint'));
const pending = statements.filter(sql => {
  const match = sql.trim().match(/^ALTER TABLE `(\w+)` ADD `(\w+)` /);
  if (!match) throw new Error('Unexpected migration statement.');
  const cols = db.prepare(`PRAGMA table_info("${match[1]}")`).all();
  if (!cols.length) throw new Error(`Expected existing table ${match[1]}.`);
  return !cols.some(col => col.name === match[2]);
});
if (pending.length) {
  const snapshot = `${target}.before-repair-${Date.now()}.bak`;
  await backup(db, snapshot);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const sql of pending) db.exec(sql);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  console.log(`Applied ${pending.length} missing columns; backup: ${snapshot}`);
} else {
  console.log('Local preview schema is already up to date.');
}
console.log(db.prepare('PRAGMA quick_check').get());
db.close();
