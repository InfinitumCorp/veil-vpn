// The extension's anonymous session: a Cumulus ID sign-in that finishes while the request for an
// anonymous session is still out must not be replaced by that anonymous session when it lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('extension: an anonymous session that lands after a sign-in does not replace it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-anon-'));
  copyFileSync(new URL('../extension/background.js', import.meta.url), path.join(dir, 'background.js'));
  writeFileSync(path.join(dir, 'config.js'), 'export const CONTROL_URL = "https://api.test";\n'
    + 'export const CID_ISSUER = "https://id.test";\nexport const CID_RETURN = "https://infinitumveilvpn.app/app-signin/?to=ext";\n');

  const local = new Map();
  const area = (m) => ({
    get: async (k) => (typeof k === 'string' ? (m.has(k) ? { [k]: m.get(k) } : {}) : Object.fromEntries(m)),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, v); },
    remove: async (k) => { for (const x of [].concat(k)) m.delete(x); },
  });
  const on = () => ({ addListener() {} });
  globalThis.chrome = {
    storage: { local: area(local), session: area(new Map()) },
    runtime: { id: 'veil', onMessage: on(), onStartup: on(), onInstalled: on() },
    tabs: { create: async () => ({ id: 1 }), remove: async () => {}, onUpdated: on() },
    proxy: { settings: { set: async () => {}, clear: async () => {} }, onProxyError: on() },
    webRequest: { onAuthRequired: on(), onCompleted: on(), onErrorOccurred: on() },
    alarms: { create() {}, clear() {}, onAlarm: on() }, idle: { queryState: async () => 'active' },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); const auth = init.headers?.authorization;
    if (u === 'https://api.test/v1/session') {
      // While the anonymous session is being made (a slow network), the Cumulus ID sign-in finishes.
      local.set('session', 'sid.key'); local.set('cid', { profile: { username: 'alice' }, token: 'cid-token' });
      return Response.json({ token: 'anon.key' });
    }
    if (u === 'https://api.test/v1/me') return Response.json({ who: auth === 'Bearer sid.key' ? 'alice' : 'anon' });
    throw new Error(`unexpected ${u}`);
  };
  try {
    const { handlers } = await import(pathToFileURL(path.join(dir, 'background.js')).href);
    assert.deepEqual(await handlers.me(), { who: 'alice' });
    assert.equal(local.get('session'), 'sid.key');
    assert.equal((await handlers.account()).signedIn, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
