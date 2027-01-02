import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBlocklist, isBlocked, nameBlocked, createCounter } from '../node/blocker.js';

test('loadBlocklist parses hosts and plain lists, skips IPs, localhost, comments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bl-'));
  const f = join(dir, 'l.txt');
  writeFileSync(f, '# c\n0.0.0.0 Ads.Example.com # x\ntracker.net\n127.0.0.1 localhost\n10.0.0.1\nxn--p1ai.xn--p1ai\n\n');
  const s = loadBlocklist([f, join(dir, 'missing'), '']);
  assert.deepEqual([...s].sort(), ['ads.example.com', 'tracker.net', 'xn--p1ai.xn--p1ai']);
});

test('isBlocked matches parents, case and trailing dot but not siblings or bare TLD', () => {
  const s = new Set(['tracker.com']);
  assert.equal(isBlocked(s, 'a.b.Tracker.com.'), true);
  assert.equal(isBlocked(s, 'tracker.com'), true);
  assert.equal(isBlocked(s, 'nottracker.com'), false);
  assert.equal(isBlocked(s, 'com'), false);
});

test('nameBlocked uses extra only when it returns exactly true', () => {
  const s = new Set();
  assert.equal(nameBlocked(s, 'x.com', () => true), true);
  assert.equal(nameBlocked(s, 'x.com', () => 'yes'), false);
  assert.equal(nameBlocked(s, 'x.com'), false);
});

test('createCounter counts per key and totals', () => {
  const c = createCounter();
  c.add('a'); c.add('a'); c.add('b');
  assert.equal(c.get('a'), 2);
  assert.equal(c.get('z'), 0);
  assert.equal(c.total(), 3);
});
