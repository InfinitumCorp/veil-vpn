import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newMaster } from '../shared/inf512.js';
import { readSealed, writeSealed } from '../shared/inf512-fs.js';

const dir = mkdtempSync(join(tmpdir(), 'inf512-'));
const env = { VEIL_MASTER_KEY: newMaster().toString('hex') };

test('sealed file is not plaintext on disk and round trips', () => {
  const f = join(dir, 'a.json');
  writeSealed(f, '{"v1":{"pass":"secretpass"}}', 'accounts', '', { env });
  assert.ok(!readFileSync(f).includes('secretpass'));
  assert.equal(readSealed(f, 'accounts', '', env).toString(), '{"v1":{"pass":"secretpass"}}');
});

test('legacy plaintext file migrates: read as-is, next write is sealed', () => {
  const f = join(dir, 'b.json');
  writeFileSync(f, '{"old":1}');
  assert.equal(readSealed(f, 'accounts', '', env).toString(), '{"old":1}');
  writeSealed(f, '{"old":1}', 'accounts', '', { env });
  assert.equal(readFileSync(f).subarray(0, 4).toString(), 'INF5');
});

test('without a key nothing changes; a sealed file without the key refuses to open', () => {
  const f = join(dir, 'c.json');
  writeSealed(f, '{"x":1}', 'accounts', '', { env: {} });
  assert.equal(readFileSync(f, 'utf8'), '{"x":1}');
  writeSealed(f, '{"x":2}', 'accounts', '', { env });
  assert.throws(() => readSealed(f, 'accounts', '', {}), /VEIL_MASTER_KEY/);
});

test('wrong key and tampered file never return data', () => {
  const f = join(dir, 'd.json');
  writeSealed(f, '{"x":1}', 'accounts', '', { env });
  assert.throws(() => readSealed(f, 'accounts', '', { VEIL_MASTER_KEY: newMaster().toString('hex') }), /authentication/);
  const b = readFileSync(f); b[40] ^= 1; writeFileSync(f, b);
  assert.throws(() => readSealed(f, 'accounts', '', env), /authentication/);
});
