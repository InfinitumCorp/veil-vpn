// The Android app's web interface (android/app/src/main/assets/www) and the site's language files
// (site/i18n) are committed copies of veil-vpn/, written by scripts/build.mjs and scripts/product-site.mjs.
// A source edit without a rebuild would ship an old copy, so the copies must match their sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const norm = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function files(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

// Generated per build, not copied: the page shell and the HRVST host setting.
const GENERATED = new Set(['index.html', 'hrvst-config.js']);

test('copies: Android web interface files match veil-vpn/ (rebuild with npm run build)', () => {
  const www = path.join(root, 'android/app/src/main/assets/www');
  const stale = files(www)
    .filter((f) => !GENERATED.has(f))
    .filter((f) => norm(path.join(www, f)) !== norm(path.join(root, 'veil-vpn', f)));
  assert.deepEqual(stale, []);
});

test('copies: site language files match veil-vpn/i18n (rebuild with node scripts/product-site.mjs)', () => {
  const site = path.join(root, 'site/i18n');
  const stale = ['i18n.js', 'i18n.css', 'start.js', 'catalogs.js']
    .filter((f) => norm(path.join(site, f)) !== norm(path.join(root, 'veil-vpn/i18n', f)));
  assert.deepEqual(stale, []);
});

test('copies: the account-deletion page carries the text in store/account-delete-body.html', () => {
  const body = norm(path.join(root, 'store/account-delete-body.html')).trim();
  assert.ok(norm(path.join(root, 'site/account/delete.html')).includes(body), 'regenerate site/account/delete.html (scripts/product-site.mjs)');
});
