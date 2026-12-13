// Every refusal the wallet and claim routes can answer must read as a sentence in the app,
// never as "Something went wrong (wallet_changed)".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (file) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
const core = read('control/core.js');
const routes = core.slice(core.indexOf("'POST /v1/wallet'"), core.indexOf("'GET /v1/ads'"));
// walletBlock() in fraud.js hands its code to fail() as a variable.
const codes = [...new Set([...routes.matchAll(/fail\(\d+, '(\w+)'\)/g)].map((m) => m[1]).concat('wallet_in_use'))];
const english = JSON.parse(read('veil-vpn/i18n/locales/en.json'));

test('wallet and claim refusals have plain messages in the app', () => {
  assert.ok(codes.includes('under_review') && codes.includes('wallet_changed'), codes.join());
  for (const file of ['veil-vpn/app.js', 'android/app/src/main/assets/www/app.js']) {
    const source = /^const errText = .*;$/m.exec(read(file));
    assert.ok(source, file);
    const errText = new Function(`${source[0]} return errText;`)();
    for (const code of codes) {
      const message = errText(new Error(code));
      assert.ok(!message.includes(code), `${file}: ${code} is shown as a raw code`);
      assert.equal(english[message], message, `${code}: message is missing from en.json`);
    }
  }
});
