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

test('every column the Node server creates also exists in a Postgres migration', async () => {
  Object.assign(process.env, {
    DB_PATH: ':memory:', TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef',
    ADMIN_KEY: 'test-admin-key-0123456789abcdef',
  });
  const { db } = await import('../control/server.js');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(tables.includes('wg_peers'));
  for (const t of tables) {
    const created = new RegExp(`create table if not exists veil_vpn\\.${t} \\(([\\s\\S]*?)\\n\\);`).exec(sql);
    assert.ok(created, `no Postgres table ${t}`);
    for (const { name } of db.prepare(`PRAGMA table_info(${t})`).all()) {
      const added = new RegExp(`alter table veil_vpn\\.${t}\\s+add column if not exists ${name}\\b`);
      assert.ok(new RegExp(`^\\s*${name}\\s`, 'm').test(created[1]) || added.test(sql), `no Postgres column ${t}.${name}`);
    }
  }
  db.close();
});
