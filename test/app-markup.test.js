// Text from the server (ads, locations) must reach the page as text, and an ad may only open an
// https address. The Android app shows this page in a WebView with a native bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const HOSTILE = '"><img src=x onerror=alert(1)>';

// Runs the app's own list, ad and ad-click code against stand-in elements.
function load(file, ad) {
  const src = readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
  const take = (re) => { const m = re.exec(src); assert.ok(m, `${file}: ${re}`); return m[0]; };
  const code = [
    take(/^const esc = .*;$/m),
    take(/^const cc = .*;$/m),
    take(/^function renderServers\([\s\S]*?\n\}$/m),
    take(/^async function loadAd\([\s\S]*?\n\}$/m),
    take(/^\$\('#ad-body'\)\.addEventListener\('click'[\s\S]*?\n\}\);$/m),
  ].join('\n');
  const els = new Map();
  const opened = [];
  const $ = (s) => {
    if (!els.has(s)) els.set(s, { addEventListener(type, fn) { this[`on${type}`] = fn; } });
    return els.get(s);
  };
  const servers = [{ id: HOSTILE, flag: '', city: HOSTILE, country: HOSTILE, load: HOSTILE }];
  const app = new Function('$', 'servers', 'api', 'window', `
    let selected = null, currentAd = null, conn = { state: 'off' };
    const srv = () => servers[0], renderRevenue = () => {}, document = { visibilityState: 'hidden' };
    ${code}
    return { renderServers, loadAd };
  `)($, servers, { ad: async () => ad }, { open: (url) => opened.push(url) });
  return { ...app, $, opened };
}

for (const file of ['veil-vpn/app.js', 'android/app/src/main/assets/www/app.js']) {
  test(`${file}: server text is not read as markup`, async () => {
    const app = load(file, { id: 'a', mark: HOSTILE, title: HOSTILE, body: HOSTILE });
    app.renderServers();
    await app.loadAd();
    for (const id of ['#srv-list', '#ad-body']) {
      const html = app.$(id).innerHTML;
      assert.ok(html.includes('&lt;img'), `${id} shows the text`);
      assert.ok(!html.includes('<img') && !html.includes(HOSTILE), `${id}: ${html}`);
    }
    assert.ok(app.$('#srv-list').innerHTML.includes('data-id="&quot;'), 'a quote cannot end an attribute');
  });

  test(`${file}: an ad opens https addresses only`, async () => {
    for (const [url, opens] of [['https://example.com/x', true], ['javascript:alert(1)', false], ['http://example.com/', false], [undefined, false]]) {
      const app = load(file, { id: 'a', mark: 'A', title: 't', body: 'b', url });
      await app.loadAd();
      app.$('#ad-body').onclick();
      assert.deepEqual(app.opened, opens ? [url] : [], String(url));
    }
  });
}
