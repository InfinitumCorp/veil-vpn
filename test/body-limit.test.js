// The Worker must not buffer an oversized request body before refusing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBodyText, parseBody, MAX_BODY_BYTES } from '../control/core.js';

const post = (body, headers = {}) => new Request('https://api.test/v1/session', { method: 'POST', body, headers, duplex: 'half' });
const tooLarge = (e) => e.code === 413 && e.message === 'body_too_large';

test('reads a normal body, including UTF-8 split across chunks and an empty one', async () => {
  const bytes = new TextEncoder().encode('{"city":"Zürich"}');
  const oneByOne = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
  assert.deepEqual(parseBody(await readBodyText(post(oneByOne))), { city: 'Zürich' });
  assert.equal(await readBodyText(new Request('https://api.test/', { method: 'POST' })), '');
  assert.equal((await readBodyText(post('a'.repeat(MAX_BODY_BYTES)))).length, MAX_BODY_BYTES);
});

test('stops reading an endless upload just past the limit', async () => {
  let pulled = 0, cancelled = false;
  const endless = new ReadableStream({
    pull(c) { pulled += 1024; c.enqueue(new Uint8Array(1024)); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readBodyText(post(endless)), tooLarge);
  assert.ok(pulled < MAX_BODY_BYTES + 8 * 1024, `pulled ${pulled} bytes`);
  assert.equal(cancelled, true);
});

test('counts bytes, not characters, and refuses a declared size over the limit unread', async () => {
  await assert.rejects(readBodyText(post('ü'.repeat(MAX_BODY_BYTES / 2 + 1))), tooLarge);
  const request = post('{}', { 'content-length': String(MAX_BODY_BYTES + 1) });
  await assert.rejects(readBodyText(request), tooLarge);
  assert.equal(request.bodyUsed, false);
});
