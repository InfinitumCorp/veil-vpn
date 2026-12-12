// The extension's control API client: a 401 for a session that has since been replaced (a Cumulus ID
// sign-in finished while the call was in flight) must not sign the person out again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('extension: a late 401 for an old session keeps the sign-in that replaced it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'veil-ext-'));
  copyFileSync(new URL('../extension/background.js', import.meta.url), path.join(dir, 'background.js'));
  writeFileSync(path.join(dir, 'config.js'), 'export const CONTROL_URL = "https://api.test";\n'
    + 'export const CID_ISSUER = "https://id.test";\nexport const CID_RETURN = "https://infinitumveilvpn.app/app-signin/?to=ext";\n');

  const local = new Map([['session', 'old.key']]);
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
  const seen = []; let signInLands = true;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); const auth = init.headers?.authorization;
    seen.push(`${u} ${auth || ''}`);
    if (u === 'https://api.test/v1/session') return Response.json({ token: 'anon.key' });
    if (u === 'https://api.test/v1/me') {
      if (auth === 'Bearer old.key') {
        // While this call is in flight, the person's Cumulus ID sign-in finishes (the first time).
        if (signInLands) {
          local.set('session', 'sid.key'); local.set('cid', { profile: { username: 'alice' }, token: 'cid-token' });
          local.set('pass', { pass: 'p', exp: Date.now() + 3_600_000 });
          signInLands = false;
        }
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      if (auth === 'Bearer sid.key') return Response.json({ who: 'alice' });
      return Response.json({ who: 'anon' });
    }
    throw new Error(`unexpected ${u}`);
  };
  try {
    const { handlers } = await import(pathToFileURL(path.join(dir, 'background.js')).href);
    assert.deepEqual(await handlers.me(), { who: 'alice' });
    assert.equal(local.get('session'), 'sid.key');
    assert.equal(local.get('cid')?.profile.username, 'alice');
    assert.equal(local.get('pass')?.pass, 'p');
    assert.ok(!seen.some((s) => s.startsWith('https://api.test/v1/session')), 'no new anonymous session');
    assert.equal((await handlers.account()).signedIn, true);

    // A 401 for the session that is still stored does sign out, and the call carries on anonymously.
    local.set('session', 'old.key');
    assert.deepEqual(await handlers.me(), { who: 'anon' });
    assert.equal(local.get('session'), 'anon.key');
    assert.equal(local.get('cid'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
