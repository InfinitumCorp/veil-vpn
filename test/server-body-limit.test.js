// The Node control server must answer an oversized body with 413, not just drop the connection.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-body-limit-'));
Object.assign(process.env, {
  NODE_ENV: 'development',
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef',
  ADMIN_KEY: 'test-admin-key-0123456789abcdef', DB_PATH: path.join(dir, 'veil.db'), NODES_FILE: path.join(dir, 'nodes.json'),
});
writeFileSync(process.env.NODES_FILE, JSON.stringify([{ id: 'dev', city: 'Test', country: 'Here', flag: '🖥️', region: 'global',
  agentUrl: 'http://127.0.0.1:1', proxy: { scheme: 'http', host: '127.0.0.1', port: 1 } }]));

let server, db, port;
before(async () => {
  const control = await import('../control/server.js');
  db = control.db;
  server = await control.start(0);
  port = server.address().port;
});
after(() => {
  server.closeAllConnections();
  server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const open = (headers = {}) => http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/session', agent: false, headers });
const answer = (req) => new Promise((resolve, reject) => {
  req.on('error', reject);
  req.on('response', (res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
  });
});

for (const [name, size] of [['just over the limit', 16_385], ['far over the limit', 200_000]]) {
  test(`a body ${name} is answered with 413`, async () => {
    const req = open({ 'content-type': 'application/json' });
    const got = answer(req);
    req.end('a'.repeat(size));
    assert.deepEqual(await got, { status: 413, body: { error: 'body_too_large' } });
  });
}

test('an upload that never ends gets the 413 and is then cut off', { timeout: 10_000 }, async () => {
  const req = open();
  const got = answer(req);
  const closed = new Promise((resolve) => req.on('close', resolve));
  let sent = 0;
  const chunk = Buffer.alloc(16_384, 'a');
  const pump = () => {
    while (!req.destroyed && sent < 32 * 1_048_576) {
      sent += chunk.length;
      if (!req.write(chunk)) return void req.once('drain', pump);
    }
  };
  pump();
  assert.equal((await got).status, 413);
  await closed;
  assert.ok(sent < 32 * 1_048_576, `server accepted ${sent} bytes`);
});
