// HRVST usage collection in the VEIL VPN interface: the per-event allowlist (veil-vpn/hrvst.js) and the
// official HRVST collector (veil-vpn/hrvst-usage.js, copied unchanged) run together against a stand-in
// HRVST server, with a stand-in window, document and fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { APP, EVENTS, usageProps, startUsage } from '../veil-vpn/hrvst.js';

const COLLECTOR = new URL('../veil-vpn/hrvst-usage.js', import.meta.url);
const OFFICIAL = new URL('../../_wt-hrvst-claude-8h/src/collector/hrvst-usage.js', import.meta.url);
const tick = () => new Promise((r) => setTimeout(r, 0));

test('hrvst: the copied collector is the official HRVST file, unchanged', { skip: !existsSync(OFFICIAL) && 'HRVST worktree not on this machine' }, () => {
  const norm = (u) => readFileSync(u, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(norm(COLLECTOR), norm(OFFICIAL));
});

test('hrvst: only allowlisted events and properties leave the interface', () => {
  assert.equal(APP, 'veil-vpn');
  assert.equal(usageProps('visit', { host: 'example.com' }), null);
  assert.deepEqual(usageProps('connect', {
    protocol: 'wireguard', tor: true, block: false,
    server: 'zrh', region: 'eu', host: 'example.com', ip: '203.0.113.9', city: 'Zürich', wallet: 'So1ana',
  }), { protocol: 'wireguard', tor: true, block: false });
  assert.deepEqual(usageProps('connect', { protocol: 'https://evil.example', tor: 'yes' }), {});
  assert.deepEqual(usageProps('connect_failed', { reason: 'handshake_timeout' }), { reason: 'handshake_timeout' });
  assert.deepEqual(usageProps('connect_failed', { reason: 'fetch https://203.0.113.9/v1 failed' }), {});
  assert.deepEqual(usageProps('disconnect', { minutes: 12.6 }), { minutes: 13 });
  assert.deepEqual(usageProps('disconnect', { minutes: 99_999 }), { minutes: 1440 });
  assert.deepEqual(usageProps('disconnect', { minutes: -1 }), {});
  assert.deepEqual(usageProps('setting', { key: 'tor', value: true }), { key: 'tor', value: true });
  assert.deepEqual(usageProps('setting', { key: 'proto', value: 'ikev2' }), { key: 'proto', value: 'ikev2' });
  assert.deepEqual(usageProps('setting', { key: 'wallet', value: 'So1anaAddress' }), {});
  assert.deepEqual(usageProps('app_open', { surface: 'android' }), { surface: 'android' });
  assert.deepEqual(usageProps('app_open', { surface: 'Mozilla/5.0' }), {});
  // Every property name passes the collector's own key rule, so nothing VEIL means to send is lost there.
  for (const spec of Object.values(EVENTS)) for (const k of Object.keys(spec)) assert.match(k, /^[a-z][a-z0-9_]{0,31}$/);
});

test('hrvst: no server set, or the demo page, collects nothing', () => {
  let inits = 0;
  const collector = { init: () => { inits++; return { track() {} }; } };
  assert.equal(startUsage({ endpoint: '', fetchToken: async () => ({ token: 't' }), collector }).active, false);
  assert.equal(startUsage({ endpoint: 'https://h.test', collector }).active, false);
  assert.equal(startUsage({}).active, false);
  assert.equal(inits, 0);
});

test('hrvst: events wait for a Cumulus ID token, then go to HRVST with it', async () => {
  // A stand-in browser for the official collector.
  const listeners = {};
  const target = { addEventListener: (n, f) => { (listeners[n] ||= []).push(f); }, dispatchEvent: (e) => { for (const f of listeners[e.type] || []) f(e); return true; } };
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body), credentials: init.credentials });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const timers = [];
  const sandbox = {
    window: target, document: { addEventListener() {}, visibilityState: 'visible' }, fetch,
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {}, Date, JSON, Promise, Error, Number, String, Object,
  };
  vm.runInNewContext(readFileSync(COLLECTOR, 'utf8'), sandbox);
  const collector = target.HRVSTUsage;
  assert.equal(typeof collector.init, 'function');

  let token = null;
  const usage = startUsage({ endpoint: 'https://hrvst.test/', fetchToken: async () => ({ token }), surface: 'android', collector, target });
  assert.equal(usage.active, true);
  await tick();
  usage.track('connect', { protocol: 'wireguard', tor: false, block: true, host: 'example.com' });
  usage.track('not_an_event', { anything: 1 });
  assert.equal(requests.length, 0);   // signed out: queued on the device, nothing sent

  token = 'cid-access';
  await usage.refresh();   // signed in while the interface was open
  await tick(); await tick();
  const consent = requests.find((r) => r.url === 'https://hrvst.test/v1/usage/consents');
  assert.ok(consent, 'creates the collection record');
  assert.deepEqual(consent.body, { app: 'veil-vpn' });
  assert.equal(consent.auth, 'Bearer cid-access');
  assert.equal(consent.credentials, 'omit');

  const sent = requests.filter((r) => r.url === 'https://hrvst.test/v1/usage/events').flatMap((r) => r.body.events);
  assert.deepEqual(sent.map((e) => e.name), ['app_open', 'connect', 'sign_in']);
  assert.deepEqual(sent[0].props, { surface: 'android' });
  assert.deepEqual(sent[1].props, { protocol: 'wireguard', tor: false, block: true });
  assert.equal(sent[2].props, undefined);
  for (const r of requests) assert.equal(r.auth, 'Bearer cid-access');
  assert.doesNotMatch(JSON.stringify(sent), /example\.com|203\.0|host/);
});
