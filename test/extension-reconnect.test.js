// The extension's reconnect behaviour, with a stand-in `chrome` API and control server.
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
let proxy = null;           // the browser-wide proxy setting
let hold = null;            // while set, /v1/connect waits for it
let refusePass = false;     // /v1/connect answers 402 pass_required
const calls = [];
const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-re-'));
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
    proxy: { settings: { set: async ({ value }) => { proxy = value; }, clear: async () => { proxy = null; } }, onProxyError: on('proxyError') },
    webRequest: { onAuthRequired: on('auth'), onCompleted: on('completed'), onErrorOccurred: on('error') },
    alarms: { create() {}, clear() {}, onAlarm: on('alarm') }, idle: { queryState: async () => 'active' },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('http://veil-check.invalid/')) return new Response(null, { status: 204, headers: { 'x-veil-node': 'a' } });
    calls.push(u.replace('https://api.test', ''));
    if (u.endsWith('/v1/session')) return Response.json({ token: 'anon.key' });
    if (u.endsWith('/v1/connect')) {
      await hold;
      if (refusePass) return Response.json({ error: 'pass_required' }, { status: 402 });
      return Response.json({ exp: Date.now() + 900_000, server: { region: 'eu' }, proxy: { scheme: 'https', host: 'a.test', port: 443, username: 'veil', password: 't' } });
    }
    return Response.json({ ok: true });
  };
  ({ handlers } = await import(pathToFileURL(path.join(dir, 'background.js')).href));
});
after(() => rmSync(dir, { recursive: true, force: true }));

const tick = () => new Promise((r) => setTimeout(r, 20));

test('disconnecting while a lease renewal is in flight stays disconnected', async () => {
  await handlers.connect({ server: 'a' });
  assert.ok(proxy);
  let release; hold = new Promise((r) => { release = r; });
  listeners.alarm({ name: 'refresh' });
  await tick();
  const reply = await handlers.disconnect();
  assert.deepEqual(Object.keys(reply).sort(), ['server', 'since', 'state']);
  release(); hold = null;
  await tick();
  assert.equal((await handlers.state()).state, 'off');
  assert.equal(proxy, null);
});

test('after the browser restarts the worker mid-reconnect, the heartbeat alarm resumes it', { timeout: 15_000 }, async () => {
  // What a stopped worker leaves behind: the error state in storage and no retry loop.
  areas.session.set('conn', { state: 'error', server: 'a', since: 1 });
  await listeners.alarm({ name: 'heartbeat' });
  assert.equal((await handlers.state()).state, 'on');
  assert.ok(proxy);
});

test('signing out tells the server to disconnect before the session is dropped', async () => {
  calls.length = 0;
  await handlers.signOut();
  assert.deepEqual(calls.filter((c) => c === '/v1/disconnect' || c === '/v1/session'), ['/v1/disconnect']);
});

test('a pass the server refuses is forgotten, so the ad is offered again', async () => {
  areas.local.set('pass', { pass: 'stale', exp: Date.now() + 3_600_000 });
  refusePass = true;
  await assert.rejects(handlers.connect({ server: 'a' }), /pass_required/);
  refusePass = false;
  assert.equal(areas.local.has('pass'), false);
});

test('cancelling while the first connect is in flight stays disconnected', async () => {
  await handlers.disconnect();
  let release; hold = new Promise((r) => { release = r; });
  const connecting = handlers.connect({ server: 'a' });
  await tick();
  await handlers.disconnect();
  release(); hold = null;
  assert.equal((await connecting).state, 'off');
  assert.equal((await handlers.state()).state, 'off');
  assert.equal(proxy, null);
});

test('an abandoned connect that fails does not undo the newer one', async () => {
  let release; hold = new Promise((r) => { release = r; });
  refusePass = true;
  const first = handlers.connect({ server: 'b' });
  await tick();
  hold = null; refusePass = false;
  await handlers.connect({ server: 'a' });
  refusePass = true; release();
  await first;
  refusePass = false;
  const s = await handlers.state();
  assert.equal(s.state, 'on');
  assert.equal(s.server, 'a');
  assert.ok(proxy);
});

test('a reconnect that throws does not stop later heartbeats from reconnecting', { timeout: 15_000 }, async () => {
  areas.session.set('conn', { state: 'error', server: 'a', since: 1 });
  const realSet = chrome.storage.session.set;
  chrome.storage.session.set = async () => { chrome.storage.session.set = realSet; throw new Error('storage gone'); };
  await assert.rejects(listeners.alarm({ name: 'heartbeat' }), /storage gone/);
  // The next heartbeat must try again, not find the reconnect still marked as running.
  await listeners.alarm({ name: 'heartbeat' });
  assert.equal((await handlers.state()).state, 'on');
  assert.ok(proxy);
});
