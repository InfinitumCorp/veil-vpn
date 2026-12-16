// The extension in Firefox, where every request asks proxy.onRequest which way to go.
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
const on = () => ({ addListener() {} });
let route;   // the proxy.onRequest listener
const badgeColours = [];
const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-ff-'));
let handlers;

before(async () => {
  installFakeIdb();
  copyFileSync(new URL('../extension/background.js', import.meta.url), path.join(dir, 'background.js'));
  copyFileSync(new URL('../extension/inf512.js', import.meta.url), path.join(dir, 'inf512.js'));
  writeFileSync(path.join(dir, 'config.js'), 'export const CONTROL_URL = "https://api.test";\nexport const CID_ISSUER = "https://id.test";\nexport const CID_RETURN = "https://site.test/app-signin/";\n');
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  globalThis.chrome = {
    storage: { local: area(areas.local), session: area(areas.session) },
    runtime: { id: 'veil', onMessage: on(), onStartup: on(), onInstalled: on() },
    tabs: { create: async () => ({ id: 1 }), remove: async () => {}, onUpdated: on() },
    proxy: { onRequest: { addListener: (f) => { route = f; } } },
    webRequest: { onAuthRequired: on(), onCompleted: on(), onErrorOccurred: on() },
    alarms: { create() {}, clear() {}, onAlarm: on() }, idle: { queryState: async () => 'active' },
    action: { setBadgeText() {}, setBadgeBackgroundColor({ color }) { badgeColours.push(color); } },
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('http://veil-check.invalid/')) return new Response(null, { status: 204, headers: { 'x-veil-node': 'a' } });
    const json = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/v1/session')) return json({ token: 'sid.key' });
    if (u.endsWith('/v1/connect')) return json({ exp: Date.now() + 900_000, tor: false, server: { region: 'eu' }, proxy: { scheme: 'https', host: 'node.test', port: 443, username: 'veil', password: 't' } });
    return json({ ok: true });
  };
  ({ handlers } = await import(pathToFileURL(path.join(dir, 'background.js'))));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('a connected request has no fallback past the node', async () => {
  await handlers.connect({ server: 'a' });
  // Firefox chains its own proxy settings behind the last entry unless that entry is null.
  assert.deepEqual(await route({ url: 'https://example.com/' }),
    [{ type: 'https', host: 'node.test', port: 443, failoverTimeout: 5 }, null]);
});

test('the control server and this machine stay direct, and so does everything after disconnect', async () => {
  assert.deepEqual(await route({ url: 'https://api.test/v1/me' }), { type: 'direct' });
  assert.deepEqual(await route({ url: 'http://127.0.0.1:8080/' }), { type: 'direct' });
  await handlers.disconnect();
  assert.deepEqual(await route({ url: 'https://example.com/' }), { type: 'direct' });
});

test('the toolbar badge is black, white or grey', () => {
  assert.ok(badgeColours.length > 0);
  for (const colour of badgeColours) assert.match(colour, /^#([0-9a-f]{2})\1\1$/i);
});
