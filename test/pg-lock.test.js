// On Postgres a report of ad revenue and the close of the same day run side by side. Both have to take
// the day's lock, inside the transaction that reads or writes the figure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createControl } from '../control/core.js';
import { pgAdapter } from '../deploy/api/src/pg.js';

const ADMIN = 'test-admin-key-0123456789abcdef';
const env = { NODE_ENV: 'development', TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', ADMIN_KEY: ADMIN, BILLING_ME_URL: '' };

// Records every statement, with BEGIN and COMMIT around each transaction.
const recorder = () => {
  const sql = [], params = [];
  const exec = async (text, p) => {
    sql.push(text); params.push(p);
    // An empty day: the member count answers one row of zeroes, every other query none.
    const rows = /COUNT\(\*\) AS members/.test(text) ? [{ members: 0, minutes: 0 }] : [];
    return { rows, count: /^INSERT INTO veil_vpn\.revenue/.test(text) ? 1 : 0 };
  };
  const db = pgAdapter(exec, async (fn) => { sql.push('BEGIN'); const r = await fn(exec); sql.push('COMMIT'); return r; });
  return { db, sql, params };
};
const control = createControl({ env: (k, d) => env[k] ?? d, nodes: [], ads: [], log: { error() {}, warn() {} } });
const at = (sql, re) => sql.findIndex((s) => re.test(s));
const LOCK = /pg_advisory_xact_lock/;

test('reported revenue is written under the lock of its day', async () => {
  const { db, sql, params } = recorder();
  const req = { method: 'POST', path: '/admin/revenue', query: new URLSearchParams(), ip: '', header: () => `Bearer ${ADMIN}` };
  const [code, body] = await control.handle(db, req, async () => ({ day: '2025-01-01', usd: 9 }));
  assert.equal(code, 200, JSON.stringify(body));
  const lock = at(sql, LOCK), write = at(sql, /^INSERT INTO veil_vpn\.revenue/);
  assert.ok(at(sql, /^BEGIN/) < lock && lock < write && write < at(sql, /^COMMIT/), sql.join('\n'));
  assert.deepEqual(params[lock - 1], ['veil_vpn:revenue:2025-01-01']); // params has no entry for BEGIN
});

test('a close takes the same lock before it checks the revenue again', async () => {
  const { db, sql, params } = recorder();
  await control.closeEpoch(db, '2025-01-01');
  const begin = at(sql, /^BEGIN/), commit = at(sql, /^COMMIT/), lock = at(sql, LOCK);
  const reread = sql.findIndex((s, i) => i > begin && /FROM veil_vpn\.revenue/.test(s));
  assert.ok(begin < lock && lock < reread && reread < commit, sql.join('\n'));
  assert.deepEqual(params[lock - 1], ['veil_vpn:revenue:2025-01-01']);
});
