// The installed web app's service worker must cache every file the page loads, or the app does not
// open offline, and must not let an error reply replace a good cached copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const dir = path.join(import.meta.dirname, '..', 'veil-vpn');
const read = (f) => readFileSync(path.join(dir, f), 'utf8');

function loadWorker({ fetchImpl }) {
  const handlers = {}, store = new Map(), puts = [];
  const cache = {
    addAll: async (files) => { for (const f of files) store.set(f, `cached:${f}`); },
    put: async (req, res) => { puts.push(req.url); store.set(req.url, res); },
  };
  const ctx = {
    self: { addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting() {}, clients: { claim() {} } },
    caches: {
      open: async () => cache,
      keys: async () => [],
      delete: async () => true,
      match: async (k) => store.get(typeof k === 'string' ? k : k.url),
    },
    fetch: fetchImpl,
    Response: { error: () => 'network-error' },
  };
  vm.runInNewContext(read('sw.js'), ctx);
  return { handlers, store, puts, files: vm.runInNewContext(`${read('sw.js')}; FILES`, { ...ctx, self: { addEventListener() {} } }) };
}

test('every file the page loads is precached', () => {
  const { files } = loadWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  const need = new Set();
  for (const [, ref] of read('index.html').matchAll(/(?:src|href)="([^"#:]+)"/g)) need.add(ref);
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return; seen.add(f); need.add(f);
    for (const [, imp] of read(f).matchAll(/^import [^;]*?from '\.\/([^']+)'/gm)) walk(path.posix.join(path.posix.dirname(f), imp));
  };
  for (const f of [...need].filter((f) => f.endsWith('.js'))) walk(f);
  assert.ok(need.has('economics.js') && need.has('firm-suite.js'));
  for (const f of need) assert.ok(files.includes(f), `${f} is loaded by the page but not precached`);
});

const respond = async (handlers, request) => {
  let p; handlers.fetch({ request, respondWith: (x) => { p = x; } });
  return p;
};

test('an error reply does not replace the cached copy; a good one does', async () => {
  const replies = { '/app.js': { ok: false, status: 500, type: 'basic' }, '/app.css': { ok: true, status: 200, type: 'basic' } };
  const w = loadWorker({ fetchImpl: async (req) => ({ ...replies[req.url], clone() { return this; } }) });
  await respond(w.handlers, { method: 'GET', url: '/app.js', mode: 'no-cors' });
  await respond(w.handlers, { method: 'GET', url: '/app.css', mode: 'no-cors' });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(w.puts, ['/app.css']);
});

test('offline: a page opens from cache, a missing script is a network error, not the HTML page', async () => {
  const w = loadWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  w.store.set('index.html', 'shell');
  assert.equal(await respond(w.handlers, { method: 'GET', url: '/#connect', mode: 'navigate' }), 'shell');
  assert.equal(await respond(w.handlers, { method: 'GET', url: '/nope.js', mode: 'no-cors' }), 'network-error');
});
