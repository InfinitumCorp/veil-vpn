// The installed web app must open without a network: veil-vpn/sw.js has to keep every file the page
// loads, and must not replace a good copy with an error answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const BASE = 'https://app.test/veil/';
const app = (f) => fileURLToPath(new URL(`../veil-vpn/${f}`, import.meta.url));
const read = (f) => readFileSync(app(f), 'utf8');

// Every local file index.html names, and every module those import, directly or through others.
function loadedFiles() {
  const seen = new Set();
  const visit = (ref, from) => {
    if (/^(?:[a-z]+:|#|\/\/)/i.test(ref)) return;
    const f = new URL(ref, new URL(from, BASE)).href.slice(BASE.length);
    if (seen.has(f)) return;
    seen.add(f);
    if (f.endsWith('.js')) for (const m of read(f).matchAll(/^(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm)) visit(m[1], f);
  };
  for (const m of read('index.html').matchAll(/<(?:link|script)\b[^>]*?\s(?:href|src)="([^"]+)"/g)) visit(m[1], 'index.html');
  return [...seen];
}

// Runs sw.js against an in-memory Cache Storage. `network` answers a URL, or throws when offline.
function worker() {
  const handlers = {};
  const stores = new Map();
  const state = { network: async (url) => new Response(`net ${url}`) };
  const abs = (r) => new URL(typeof r === 'string' ? r : r.url, BASE).href;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const s = stores.get(name);
    return {
      put: async (r, res) => { s.set(abs(r), res); },
      addAll: async (list) => { for (const f of list) s.set(abs(f), await state.network(abs(f))); },
    };
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (k) => stores.delete(k),
    match: async (r) => { for (const s of stores.values()) if (s.has(abs(r))) return s.get(abs(r)).clone(); },
  };
  const self = { addEventListener: (k, fn) => { handlers[k] = fn; }, skipWaiting() {}, clients: { claim() {} }, location: new URL('sw.js', BASE) };
  vm.runInNewContext(read('sw.js'), { self, caches, fetch: (r) => state.network(abs(r)), Response, URL, Promise });
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    state,
    install: async () => { let p; handlers.install({ waitUntil: (x) => { p = x; } }); await p; },
    get: async (path, extra = {}) => {
      let p;
      handlers.fetch({ request: { method: 'GET', url: abs(path), mode: 'no-cors', ...extra }, respondWith: (x) => { p = x; } });
      const res = await p;
      await settle();
      return res;
    },
  };
}
const offline = async () => { throw new TypeError('offline'); };

test('everything the page loads is there offline right after installing', async () => {
  const files = loadedFiles();
  assert.ok(files.includes('economics.js') && files.includes('i18n/catalogs.js'), 'the file walk follows imports');
  for (const f of files) assert.ok(existsSync(app(f)), `${f} exists`);
  const sw = worker();
  await sw.install();
  sw.state.network = offline;
  for (const f of files) {
    const res = await sw.get(f);
    assert.equal(await res.text(), `net ${BASE}${f}`, `${f} is precached`);
  }
});

test('an error answer does not replace the cached copy', async () => {
  const sw = worker();
  await sw.install();
  sw.state.network = async () => new Response('bad gateway', { status: 502 });
  assert.equal((await sw.get('app.js')).status, 502); // passed on as it is
  sw.state.network = offline;
  assert.equal(await (await sw.get('app.js')).text(), `net ${BASE}app.js`);
});

test('offline, only a page load falls back to index.html', async () => {
  const sw = worker();
  await sw.install();
  sw.state.network = offline;
  const page = await sw.get('?from=home', { mode: 'navigate' });
  assert.equal(await page.text(), `net ${BASE}index.html`);
  assert.equal((await sw.get('missing.js')).type, 'error');
});

test("other origins' answers are not stored", async () => {
  const sw = worker();
  await sw.install();
  await sw.get('https://api.test/v1/me');
  sw.state.network = offline;
  assert.equal((await sw.get('https://api.test/v1/me')).type, 'error');
});
