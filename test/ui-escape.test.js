// The interface puts text from the control server (server list, ads) into HTML. In the Android app the
// page can reach the VPN bridge, so that text must always be escaped, never become markup or script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const files = ['veil-vpn/app.js', 'android/app/src/main/assets/www/app.js'];
const read = (f) => readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');

test('server names, ad text and history rows are escaped before they go into HTML', () => {
  for (const f of files) {
    const src = read(f);
    const html = src.split('\n').filter((l) => l.includes('innerHTML')).join('\n');
    for (const field of ['s.id', 's.city', 's.country', 's.load', 'a.mark', 'a.title', 'a.body']) {
      assert.equal(html.includes(`\${${field}}`), false, `${f}: ${field} goes into HTML unescaped`);
    }
    // The ad revenue history table is built on the line after its innerHTML.
    for (const field of ['h.minutes', 'h.day.slice(5)']) assert.equal(src.includes(`>\${${field}}<`), false, `${f}: ${field} goes into HTML unescaped`);
    const def = /^const esc = (.+);$/m.exec(src);
    assert.ok(def, f);
    // Defined before the first function that renders server text.
    assert.ok(def.index < src.indexOf('function renderServers'), f);
    const esc = new Function(`return ${def[1]}`)();
    assert.equal(esc('<img src=x onerror="alert(1)">&'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;');
  }
});

test('an ad link opens only when it is a web address', () => {
  for (const f of files) {
    const src = read(f);
    assert.match(src, /if \(\/\^https\?:\\\/\\\/\/i\.test\(currentAd\.url \|\| ''\)\) window\.open\(currentAd\.url/, f);
  }
});
