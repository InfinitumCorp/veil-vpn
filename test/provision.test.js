// A new server runs only what provision.sh copies to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the files provision.sh installs are enough to start the node agent', async () => {
  const script = readFileSync(path.join(root, 'node/provision.sh'), 'utf8');
  const copied = [...script.matchAll(/^cp -r (.*) "\$APP_DIR\/"\r?$/gm)]
    .flatMap((m) => [...m[1].matchAll(/\$\(dirname "\$0"\)\/\.\.\/([\w-]+)/g)].map((d) => d[1]));
  assert.ok(copied.includes('node'), 'provision.sh copies node/');
  const app = mkdtempSync(path.join(tmpdir(), 'veil-app-'));
  try {
    for (const d of copied) cpSync(path.join(root, d), path.join(app, d), { recursive: true });
    writeFileSync(path.join(app, 'package.json'), '{"type":"module"}\n');
    // Importing resolves every module the agent needs, without opening any port.
    const error = await new Promise((resolve) => execFile(process.execPath,
      ['--input-type=module', '-e', "await import('./node/node.js'); process.exit(0)"],
      { cwd: app, timeout: 20_000, env: { ...process.env, TOKEN_SECRET: 'x'.repeat(32), AGENT_SECRET: 'y'.repeat(32), WG_DRY_RUN: '1' } },
      (e, out, err) => resolve(e ? err || e.message : null)));
    assert.equal(error, null);
  } finally { rmSync(app, { recursive: true, force: true }); }
});
