// Apply a Supabase migration file over the pooler, using deploy/api's own postgres driver.
// Usage: node apply-migration.mjs supabase/migrations/20261206_veil_inf512_wallet_tag.sql
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', 'deploy', 'api', 'package.json'));
const postgres = require('postgres');

const file = process.argv[2];
const url = process.env.SUPABASE_DB_URL;
if (!file || !url) { console.error('usage: node apply-migration.mjs <migration.sql>  (SUPABASE_DB_URL set)'); process.exit(1); }

const sql = postgres(url, { prepare: false, max: 1, connect_timeout: 30 });
const statements = readFileSync(file, 'utf8')
  .split(/;\s*(?:\n|$)/)
  .map((s) => s.trim())
  .filter((s) => s && !s.startsWith('--'));

console.log(`applying ${statements.length} statement(s) from ${file}`);
for (const [i, statement] of statements.entries()) {
  try {
    await sql.unsafe(statement);
    console.log(`${i + 1} ok:`, statement.replace(/\s+/g, ' ').slice(0, 90));
  } catch (e) {
    console.error(`${i + 1} FAILED:`, e.message);
    process.exitCode = 1;
  }
}
await sql.end({ timeout: 5 });
