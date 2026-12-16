// Late answers about an old session must not undo a sign-in that happened in the meantime.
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
const tabs = []; const closed = [];
let holdMe = null;     // while set, /v1/me with the old session waits for it
let holdAnon = null;   // while set, the anonymous /v1/session waits for it
const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-stale-'));
let handlers;

before(async () => {
  installFakeIdb();
  copyFileSync(new URL('../extension/background.js', import.meta.url), path.join(dir, 'background.js'));
  copyFileSync(new URL('../extension/inf512.js', import.meta.url), path.join(dir, 'inf512.js'));
  writeFileSync(path.join(dir, 'config.js'), 'export const CONTROL_URL = "https://api.test";\nexport const CID_ISSUER = "https://id.test";\nexport const CID_RETURN = "https://site.test/app-signin/";\n');
  globalThis.chrome = {
    storage: { local: area(areas.local), session: area(areas.session) },
    runtime: { id: 'veil', onMessage: on('message'), onStartup: on('startup'), onInstalled: on('installed') },
    tabs: { create: async ({ url }) => { tabs.push(url); return { id: tabs.length }; }, remove: async (id) => { closed.push(id); }, onUpdated: on('tabUpdated') },
    proxy: { settings: { set: async () => {}, clear: async () => {} }, onProxyError: on('proxyError') },
    webRequest: { onAuthRequired: on('auth'), onCompleted: on('completed'), onErrorOccurred: on('error') },
    alarms: { create() {}, clear() {}, onAlarm: on('alarm') }, idle: { queryState: async () => 'active' },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://id.test/api/id/token') return Response.json({ access_token: 'cid-access-token-0123456789', profile: { username: 'alice' } });
    if (u === 'https://api.test/v1/session') {
      if (JSON.parse(init.body).cid_token) return Response.json({ token: 'sid.key' });
      await holdAnon;
      return Response.json({ token: 'anon.key' });
    }
    if (u === 'https://api.test/v1/me') {
      if (init.headers.authorization === 'Bearer sid.key') return Response.json({ who: 'alice' });
      await holdMe;
      return Response.json({ error: 'sign_in_required' }, { status: 401 });
    }
    throw new Error(`unexpected ${u}`);
  };
  ({ handlers } = await import(pathToFileURL(path.join(dir, 'background.js')).href));
});
after(() => rmSync(dir, { recursive: true, force: true }));

const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
async function signIn() {
  await handlers.signIn({});
  const id = tabs.length;
  const state = new URL(tabs[id - 1]).searchParams.get('state');
  listeners.tabUpdated(id, { url: `https://site.test/app-signin/?code=c&state=${state}` });
  await until(() => closed.includes(id));
}

test('a late 401 for the old session does not sign the person out of the new one', async () => {
  areas.local.clear();
  areas.local.set('session', 'old.key');
  let release; holdMe = new Promise((r) => { release = r; });
  const late = handlers.me();
  await new Promise((r) => setTimeout(r, 20));
  await signIn();
  release(); holdMe = null;
  assert.deepEqual(await late, { who: 'alice' });   // retried with the new session
  assert.equal((await handlers.account()).signedIn, true);
});

test('an anonymous session that arrives after sign-in does not replace it', async () => {
  areas.local.clear();
  let release; holdAnon = new Promise((r) => { release = r; });
  const early = handlers.me();
  await new Promise((r) => setTimeout(r, 20));
  await signIn();
  release(); holdAnon = null;
  assert.deepEqual(await early, { who: 'alice' });
  assert.equal((await handlers.account()).signedIn, true);
  assert.deepEqual(await handlers.me(), { who: 'alice' });
});
