// The site's Cumulus ID return page, run with a stand-in document and location.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../site/app-signin/app-signin.js', import.meta.url), 'utf8');
function run(search) {
  const els = { msg: { textContent: '' }, sub: { textContent: '' }, open: { href: '', hidden: true } };
  const went = [];
  vm.runInNewContext(src, {
    URLSearchParams,
    location: { search, replace: (u) => went.push(u) },
    document: { getElementById: (id) => els[id] },
  });
  return { els, went };
}

test('a code goes to the Android app over its link scheme', () => {
  const { els, went } = run('?to=veilvpn&code=abc&state=s1');
  assert.deepEqual(went, ['veilvpn://cid?code=abc&state=s1']);
  assert.equal(els.open.hidden, false);
  assert.equal(els.msg.textContent, 'Signed in.');
});

test('a cancel at Cumulus ID reaches the Android app, and the page stays the same', () => {
  const { els, went } = run('?to=veilvpn&error=access_denied&state=s1');
  assert.deepEqual(went, ['veilvpn://cid?error=access_denied&state=s1']);
  assert.equal(els.open.hidden, true);
  assert.equal(els.msg.textContent, 'Sign-in did not finish.');
});

test('nothing is opened for the extension, an unknown scheme, or an error without a state', () => {
  assert.deepEqual(run('?to=ext&error=access_denied&state=s1').went, []);
  assert.deepEqual(run('?to=javascript&error=x&state=s1').went, []);
  assert.deepEqual(run('?to=veilvpn&error=access_denied').went, []);
  assert.deepEqual(run('?to=ext&code=abc&state=s1').went, []);
});
