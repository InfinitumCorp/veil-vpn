// A lease or login with an exp far in the future is refused: it would never expire in practice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-expmax-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'expmax-test', PROXY_PORT: '19630', AGENT_PORT: '19631', HOOK_PORT: '19632',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'), ACCOUNTS_FILE: path.join(dir, 'accounts.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const post = (url, body) => fetch(`http://127.0.0.1:19631${url}`, { method: 'POST', headers: { authorization: `Bearer ${AGENT}` }, body: JSON.stringify(body) });
const key = 'D'.repeat(43) + '=';

test('/peers refuses an exp beyond a year', async () => {
  assert.equal((await post('/peers', { publicKey: key, ip: '10.66.0.9', exp: 1e300 })).status, 400);
  assert.equal((await post('/peers', { publicKey: key, ip: '10.66.0.9', exp: Date.now() + 2 * 366 * 86_400_000 })).status, 400);
  assert.equal((await post('/peers', { publicKey: key, ip: '10.66.0.9', exp: Date.now() + 7 * 86_400_000 })).status, 200);
});
test('/accounts refuses a negative or far-future exp', async () => {
  const acct = { user: 'v0123456789abcde', pass: 'Abcdefghij0123456789abcd' };
  for (const exp of [1e300, -1, Date.now() + 5 * 366 * 86_400_000]) assert.equal((await post('/accounts', { ...acct, exp })).status, 400, String(exp));
  assert.equal((await post('/accounts', { ...acct, exp: Date.now() + 60_000 })).status, 200);
});
