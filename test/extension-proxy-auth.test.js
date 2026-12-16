// The node token goes to VEIL nodes only. Other proxies that ask for a password are left to the browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installFakeIdb } from './helpers/fake-idb.js';

const areas = { local: new Map(), session: new Map() };
const area = (m) => ({
  get: async (k) => (typeof k === 'string' ? (m.has(k) ? { [k]: m.get(k) } : {}) : Object.fromEntries(m)),
  set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, v); },
  remove: async (k) => { for (const x of [].concat(k)) m.delete(x); },
});
const listeners = {}; const on = (name) => ({ addListener: (f) => { listeners[name] = f; } });
const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-auth-'));
const nodes = { a: 'a.nodes.test', b: 'B.nodes.test' };
let handlers;

before(async () => {
  installFakeIdb();
  copyFileSync(new URL('../extension/background.js', import.meta.url), path.join(dir, 'background.js'));
  copyFileSync(new URL('../extension/inf512.js', import.meta.url), path.join(dir, 'inf512.js'));
  writeFileSync(path.join(dir, 'config.js'), 'export const CONTROL_URL = "https://api.test";\nexport const CID_ISSUER = "https://id.test";\nexport const CID_RETURN = "https://site.test/app-signin/";\n');
  globalThis.chrome = {
    storage: { local: area(areas.local), session: area(areas.session) },
    runtime: { id: 'veil', onMessage: on('message'), onStartup: on('startup'), onInstalled: on('installed') },
    tabs: { create: async () => ({ id: 1 }), remove: async () => {}, onUpdated: on('tabUpdated') },
    proxy: { settings: { set: async () => {}, clear: async () => {} }, onProxyError: on('proxyError') },
    webRequest: { onAuthRequired: on('auth'), onCompleted: on('completed'), onErrorOccurred: on('error') },
    alarms: { create() {}, clear() {}, onAlarm: on('alarm') }, idle: { queryState: async () => 'active' },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('http://veil-check.invalid/')) return new Response(null, { status: 204, headers: { 'x-veil-node': 'a' } });
    if (u === 'https://api.test/v1/session') return Response.json({ token: 'anon.key' });
    if (u === 'https://api.test/v1/disconnect') return Response.json({ ok: true });
    if (u === 'https://api.test/v1/connect') {
      const { server } = JSON.parse(init.body);
      return Response.json({ exp: Date.now() + 900_000, server: { region: 'eu' }, proxy: { scheme: 'https', host: nodes[server], port: 443, username: 'veil', password: `token-${server}` } });
    }
    throw new Error(`unexpected ${u}`);
  };
  ({ handlers } = await import(pathToFileURL(path.join(dir, 'background.js')).href));
});
after(() => rmSync(dir, { recursive: true, force: true }));

let requests = 0;
const challenge = (host, port = 443, requestId = String(++requests)) =>
  new Promise((done) => listeners.auth({ requestId, isProxy: true, challenger: { host, port } }, done));

test('only the connected node is given the token', async () => {
  // Before any connection, the person's own proxy must be able to ask for its password.
  assert.deepEqual(await challenge('proxy.corp.test', 8080), {});

  await handlers.connect({ server: 'a' });
  assert.deepEqual(await challenge('a.nodes.test'), { authCredentials: { username: 'veil', password: 'token-a' } });
  assert.deepEqual(await challenge('proxy.corp.test', 8080), {});
  assert.deepEqual(await challenge('a.nodes.test', 8443), {});

  // After a switch the old node gets nothing, and no password prompt either.
  await handlers.connect({ server: 'b' });
  assert.deepEqual(await challenge('a.nodes.test'), { cancel: true });
  assert.deepEqual(await challenge('b.nodes.test'), { authCredentials: { username: 'veil', password: 'token-b' } });

  await handlers.disconnect();
  assert.deepEqual(await challenge('b.nodes.test'), { cancel: true });
  assert.deepEqual(await challenge('proxy.corp.test', 8080), {});
});

test('a proxy that keeps asking the same request is never cancelled by VEIL', async () => {
  await handlers.connect({ server: 'a' });
  for (let i = 0; i < 4; i++) assert.deepEqual(await challenge('proxy.corp.test', 8080, 'same'), {});
  // A node that refuses the token twice is given up on.
  await challenge('a.nodes.test', 443, 'again');
  await challenge('a.nodes.test', 443, 'again');
  assert.deepEqual(await challenge('a.nodes.test', 443, 'again'), { cancel: true });
});
