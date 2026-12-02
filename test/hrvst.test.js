// HRVST usage collection in the VEIL VPN interface: the per-event allowlist (veil-vpn/hrvst.js) and the
// official HRVST collector (veil-vpn/hrvst-usage.js, copied unchanged) run together against a stand-in
// HRVST server, with a stand-in window, document and fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { APP, EVENTS, SCREENS, usageProps, startUsage } from '../veil-vpn/hrvst.js';

const COLLECTOR = new URL('../veil-vpn/hrvst-usage.js', import.meta.url);
const ANDROID_COLLECTOR = new URL('../android/app/src/main/assets/www/hrvst-usage.js', import.meta.url);
const HRVST_REPO = fileURLToPath(new URL('../../_wt-hrvst-claude-8h/', import.meta.url));
const tick = () => new Promise((r) => setTimeout(r, 0));
const norm = (text) => text.replace(/\r\n/g, '\n');

// The official collector as HRVST last committed it. Uncommitted edits in that worktree are work in
// progress, not a release, and must not decide whether VEIL's copy is right.
function officialCollector() {
  if (!existsSync(HRVST_REPO)) return null;
  try {
    return execFileSync('git', ['-C', HRVST_REPO, 'show', 'HEAD:src/collector/hrvst-usage.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return null; }
}
const OFFICIAL = officialCollector();

test('hrvst: the copied collector is the official HRVST file, unchanged', { skip: OFFICIAL === null && 'HRVST repo not on this machine' }, () => {
  assert.equal(norm(readFileSync(COLLECTOR, 'utf8')), norm(OFFICIAL));
  assert.equal(norm(readFileSync(ANDROID_COLLECTOR, 'utf8')), norm(OFFICIAL));
});

test('hrvst: the collector is started with automatic capture off, so only allowlisted events are sent', () => {
  // HRVST's collector may capture errors, web vitals and campaign data by itself (options.auto). Those
  // events would skip VEIL's allowlist, so VEIL always asks for none.
  const seen = [];
  const collector = { init: (o) => { seen.push(o); return { track() {} }; } };
  startUsage({ endpoint: 'https://h.test', fetchToken: async () => ({ token: null }), surface: 'android', collector, target: {} });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auto, false);
  assert.equal(seen[0].app, 'veil-vpn');
  assert.equal(seen[0].endpoint, 'https://h.test/v1/usage');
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
  // A page error and an unhandled rejection: with automatic capture off, the collector records neither.
  target.dispatchEvent({ type: 'error', message: 'boom at https://203.0.113.9/x', filename: 'app.js', lineno: 3 });
  target.dispatchEvent({ type: 'unhandledrejection', reason: new Error('nope') });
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
  // Each event carries the collector's random id for the server's duplicate check, and nothing else new.
  for (const e of sent) assert.match(e.eid, /^[A-Za-z0-9_-]{8,40}$/);   // the HRVST server's EVENT_ID rule
  for (const e of sent) assert.deepEqual(Object.keys(e).filter((k) => !['name', 'at', 'eid', 'props'].includes(k)), []);
  assert.doesNotMatch(JSON.stringify(sent), /example\.com|203\.0|host/);
});

test('hrvst: tab changes go to HRVST as the catalog event screen.view, through the collector', async () => {
  const listeners = {};
  const target = { addEventListener: (n, f) => { (listeners[n] ||= []).push(f); }, dispatchEvent: (e) => { for (const f of listeners[e.type] || []) f(e); return true; } };
  const requests = [];
  const fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
  const timers = [];
  const sandbox = {
    window: target, document: { addEventListener() {}, visibilityState: 'visible' }, fetch,
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {}, Date, JSON, Promise, Error, Number, String, Object, Array, Math, Uint8Array,
  };
  vm.runInNewContext(readFileSync(COLLECTOR, 'utf8'), sandbox);

  const usage = startUsage({ endpoint: 'https://hrvst.test', fetchToken: async () => ({ token: 'cid-access' }), surface: 'extension', collector: target.HRVSTUsage, target });
  await tick();
  assert.deepEqual([...SCREENS], ['connect', 'servers', 'earn', 'revenue', 'settings']);
  usage.screen('connect');
  usage.screen('connect');            // the same tab again: not recorded twice
  usage.screen('servers');
  usage.screen('pk_9f3a?host=x');     // not a tab: dropped
  usage.screen('settings');
  for (const f of timers.splice(0)) f();   // the collector's flush timer
  await tick(); await tick();

  const sent = requests.filter((r) => r.url === 'https://hrvst.test/v1/usage/events').flatMap((r) => r.body.events);
  const views = sent.filter((e) => e.name === 'screen.view');
  assert.deepEqual(views.map((e) => e.props), [
    { route: '/connect' },
    { route: '/servers', from: '/connect' },
    { route: '/settings', from: '/servers' },
  ]);
  // The collector-off path exposes screen() too, so the interface can call it unconditionally.
  assert.doesNotThrow(() => startUsage({}).screen('connect'));
});

test('hrvst: the iOS / macOS allowlist (VeilUsage.swift) matches hrvst.js', () => {
  const swift = readFileSync(new URL('../apps/apple/VeilVPNKit/Sources/VeilVPNKit/VeilUsage.swift', import.meta.url), 'utf8');
  // The quoted words on the one line that declares `marker`.
  const words = (text, marker, quote) => {
    const line = text.split('\n').find((l) => l.includes(marker));
    assert.ok(line, `${marker} not found`);
    return [...line.matchAll(new RegExp(`${quote}([^${quote}]+)${quote}`, 'g'))].map((x) => x[1]).sort();
  };
  const set = (name) => words(swift, `static let ${name}: Set<String> = [`, '"');
  const js = readFileSync(new URL('../veil-vpn/hrvst.js', import.meta.url), 'utf8');
  const jsSet = (name) => words(js, `const ${name} = new Set([`, "'");
  assert.deepEqual(set('surfaces'), jsSet('SURFACES'));
  assert.deepEqual(set('protocols'), jsSet('PROTOCOLS'));
  assert.deepEqual(set('settingKeys'), jsSet('SETTINGS'));
  assert.deepEqual(set('screens'), [...SCREENS].sort());
  const swiftEvents = [...swift.matchAll(/^\s+"([a-z_.]+)": \[/gm)].map((x) => x[1]).sort();
  assert.deepEqual(swiftEvents, [...Object.keys(EVENTS), 'screen.view'].sort());
});
