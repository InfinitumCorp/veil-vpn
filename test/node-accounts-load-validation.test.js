// A tampered ACCOUNTS_FILE must not inject lines into the strongSwan secrets file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-acct-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
const exp = Date.now() + 3600_000;
const evil = 'v' + '1'.repeat(15), good = 'v' + '2'.repeat(15), fresh = 'v' + '3'.repeat(15);
writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({
  [evil]: { pass: 'x"\n  }\n  eap-vevil { id = root secret = "pwned', live: exp, manual: 0 },
  [good]: { pass: 'A'.repeat(24), live: exp, manual: 0 },
}));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'acct-test', PROXY_PORT: '19620', AGENT_PORT: '19621', HOOK_PORT: '19622',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
  ACCOUNTS_FILE: path.join(dir, 'accounts.json'), SWAN_SECRETS: path.join(dir, 'secrets.conf'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

test('stored login with a malformed password is dropped; valid one kept', async () => {
  const r = await fetch('http://127.0.0.1:19621/accounts', { method: 'POST', headers: { authorization: `Bearer ${AGENT}`, 'content-type': 'application/json' },
    body: JSON.stringify({ user: fresh, pass: 'B'.repeat(24), exp }), signal: AbortSignal.timeout(3000) });
  assert.equal(r.status, 200);
  const text = readFileSync(path.join(dir, 'secrets.conf'), 'utf8');
  assert.ok(!text.includes('pwned') && !text.includes(evil));
  assert.ok(text.includes(`eap-${good}`) && text.includes(`eap-${fresh}`));
});
