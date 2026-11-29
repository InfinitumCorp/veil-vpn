import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HANDSHAKE_WAIT_MS, PROBE_WAIT_MS, TUNNEL_GRACE_MS, OBFUSCATE_ISO, OBFUSCATE_MCC,
  wantsStealth, networkHint, decide,
} from '../shared/connect-watch.js';

const wg = (over) => decide({ protocol: 'wireguard', state: 'connecting', tunnelUp: true, triedFallback: false, everOn: false, waitedMs: 0, ...over });

test('a WireGuard handshake that never arrives falls back once, then a stealth tunnel that never probes fails', () => {
  assert.equal(wg({ waitedMs: HANDSHAKE_WAIT_MS - 1 }), 'wait');
  assert.equal(wg({ waitedMs: HANDSHAKE_WAIT_MS }), 'fall_back');
  // Packets or not: no handshake is the blocked-UDP case, including Wi-Fi where the country read was empty.
  assert.equal(wg({ waitedMs: HANDSHAKE_WAIT_MS, sent: false }), 'fall_back');
  assert.equal(wg({ waitedMs: HANDSHAKE_WAIT_MS, triedFallback: true }), 'fail');
  assert.equal(decide({ protocol: 'vless', state: 'connecting', tunnelUp: true, waitedMs: PROBE_WAIT_MS - 1 }), 'wait');
  assert.equal(decide({ protocol: 'vless', state: 'connecting', tunnelUp: true, waitedMs: PROBE_WAIT_MS }), 'fail');
  assert.equal(decide({ protocol: 'proxy', state: 'connecting', tunnelUp: true, waitedMs: PROBE_WAIT_MS }), 'fail');
});

test('a WireGuard tunnel that dies before the first handshake switches instead of hanging', () => {
  assert.equal(wg({ tunnelUp: false, waitedMs: TUNNEL_GRACE_MS - 1 }), 'wait');
  assert.equal(wg({ tunnelUp: false, waitedMs: TUNNEL_GRACE_MS }), 'fall_back');
  assert.equal(decide({ protocol: 'wireguard', state: 'error', everOn: false, triedFallback: false, tunnelUp: false, waitedMs: 0 }), 'fall_back');
  // Already protected, then the handshake went stale: the supervisor reconnects that protocol.
  assert.equal(decide({ protocol: 'wireguard', state: 'error', everOn: true, waitedMs: 60_000 }), 'wait');
  assert.equal(decide({ protocol: 'wireguard', state: 'on', waitedMs: 60_000 }), 'wait');
  assert.equal(decide({ protocol: 'wireguard', state: 'off', waitedMs: 60_000 }), 'wait');
});

test('an Xray tunnel that disappears, and an IKEv2 session that never comes up, fail closed', () => {
  assert.equal(decide({ protocol: 'vless', state: 'connecting', tunnelUp: false, waitedMs: TUNNEL_GRACE_MS }), 'fail');
  assert.equal(decide({ protocol: 'ikev2', state: 'connecting', tunnelUp: false, waitedMs: TUNNEL_GRACE_MS }), 'wait');
  assert.equal(decide({ protocol: 'ikev2', state: 'connecting', tunnelUp: true, waitedMs: HANDSHAKE_WAIT_MS }), 'fail');
  assert.equal(decide({ protocol: 'wireguard', state: 'connecting', triedFallback: true, tunnelUp: false, waitedMs: 60_000 }), 'fail');
});

test('Wi-Fi with an empty telephony country still starts on stealth when the network is obfuscated', () => {
  const now = 1_000_000;
  // The bug: both ISO reads come back empty on Wi-Fi, so the old check skipped stealth.
  assert.equal(wantsStealth({ now, countries: ['', null], mcc: 0 }), false);
  assert.equal(wantsStealth({ now, recommend: 'amneziawg', countries: ['', null], mcc: 0 }), true);
  assert.equal(wantsStealth({ now, countries: ['ru'], mcc: 0 }), true);
  assert.equal(wantsStealth({ now, countries: ['  RU '], mcc: 0 }), true);
  assert.equal(wantsStealth({ now, mcc: 250 }), true);
  assert.equal(wantsStealth({ now, countries: ['DE'], mcc: 262 }), false);
  // A day after a real block, keep Xray even if the server would allow WireGuard.
  assert.equal(wantsStealth({ until: now + 1, now, recommend: 'wireguard', countries: ['DE'], mcc: 262 }), true);
  // Roaming: the server saw a WireGuard country. The Russian SIM must not force Xray.
  assert.equal(wantsStealth({ now, recommend: 'wireguard', countries: ['RU'], mcc: 250 }), false);
  assert.equal(wantsStealth({ until: now - 1, now, recommend: null, countries: ['BY'], mcc: 0 }), true);
});

test('the server network hint ignores unknown countries', () => {
  assert.deepEqual(networkHint('amneziawg', 'ru'), { recommend: 'amneziawg', country: 'RU' });
  assert.deepEqual(networkHint('wireguard', null), { recommend: 'wireguard', country: null });
  assert.deepEqual(networkHint('nope', 'XX'), { recommend: null, country: null });
  assert.deepEqual(networkHint('', 'T1'), { recommend: null, country: null });
  assert.deepEqual(networkHint(null, 'null'), { recommend: null, country: null });
});

test('the Android supervisor uses these same limits and countries', () => {
  const kt = readFileSync(new URL('../android/app/src/main/java/com/infinitum/veilvpn/ConnectWatch.kt', import.meta.url), 'utf8');
  // Kotlin writes 20_000L; keep the digits in lockstep with the JS constants.
  const ktMs = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '_')}L`;
  assert.match(kt, new RegExp(`HANDSHAKE_WAIT_MS = ${ktMs(HANDSHAKE_WAIT_MS)}`));
  assert.match(kt, new RegExp(`PROBE_WAIT_MS = ${ktMs(PROBE_WAIT_MS)}`));
  assert.match(kt, new RegExp(`TUNNEL_GRACE_MS = ${ktMs(TUNNEL_GRACE_MS)}`));
  for (const iso of OBFUSCATE_ISO) assert.match(kt, new RegExp(`"${iso}"`));
  for (const mcc of OBFUSCATE_MCC) assert.match(kt, new RegExp(`\\b${mcc}\\b`));
  assert.match(kt, /fun decide\(/);
  assert.match(kt, /Action\.FALL_BACK/);
  assert.match(kt, /Action\.FAIL/);
});
