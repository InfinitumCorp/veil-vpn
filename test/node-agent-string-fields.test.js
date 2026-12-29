// Identifier fields given as arrays/objects must be rejected, not coerced to a string by the regexes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-strfields-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'strfields-test', PROXY_PORT: '19630', AGENT_PORT: '19631', HOOK_PORT: '19632',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const post = (url, obj) => fetch(`http://127.0.0.1:19631${url}`, { method: 'POST', headers: { authorization: `Bearer ${AGENT}` }, body: JSON.stringify(obj), signal: AbortSignal.timeout(3000) });
const KEY = 'A'.repeat(43) + '=';

test('POST /peers with ip as a one-element array answers 400', async () => {
  assert.equal((await post('/peers', { publicKey: KEY, ip: ['10.66.0.2'] })).status, 400);
});
test('POST /peers with publicKey as an array answers 400', async () => {
  assert.equal((await post('/peers', { publicKey: [KEY], ip: '10.66.0.2' })).status, 400);
});
test('POST /accounts with user/pass as arrays answers 400', async () => {
  assert.equal((await post('/accounts', { user: ['v0123456789abcde'], pass: 'a'.repeat(24), exp: Date.now() + 1000 })).status, 400);
  assert.equal((await post('/accounts', { user: 'v0123456789abcde', pass: ['a'.repeat(24)], exp: Date.now() + 1000 })).status, 400);
});
test('a well-formed peer still works', async () => {
  assert.equal((await post('/peers', { publicKey: KEY, ip: '10.66.0.2' })).status, 200);
});
