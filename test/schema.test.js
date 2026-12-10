// The control API runs on SQLite (control/server.js) and on Postgres (supabase/migrations). These
// checks keep the two from drifting apart; the Worker tests in deploy/api need PGlite installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(new URL(f, dir), 'utf8').replace(/--.*$/gm, '')).join('\n').toLowerCase();

test('Postgres accepts every connection mode the API records', () => {
  const created = /create table if not exists veil_vpn\.conns \(([\s\S]*?)\n\);/.exec(sql);
  assert.ok(created, 'conns table');
  const limited = /check \(mode in/.test(created[1]);
  assert.ok(!limited || /alter table veil_vpn\.conns drop constraint if exists conns_mode_check/.test(sql),
    'conns.mode is still limited to the first two protocols');
});
