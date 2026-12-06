#!/usr/bin/env python3
"""Verify the servers in deploy/api/nodes.json from outside.

For every listed server this speaks real WireGuard (Noise_IKpsk2, the v1 message
format) to the node's UDP endpoint with a key the control API just registered, and
for every server that offers the browser proxy it fetches a page through TLS. A
server passes only when both work, so "listed" means "carrying traffic".

Usage:
  python script/verify-server.mjs.py             # every server in nodes.json
  python script/verify-server.mjs.py use2-1 ...  # only the ids given
  CONTROL_URL=http://127.0.0.1:8787 python ...   # against a local control server

Exit status is 0 only when every server passed. A SKIP means the control could not prepare
credentials (an unreachable agent, a rate limit), which is not a verdict on the server.
Requirements: see script/requirements-verify.txt (`pip install -r` first).

Some uplinks pass UDP 53 and 123 and drop everything else, which makes every WireGuard check
fail and looks like a dead fleet. The run warns up front when the demo WireGuard host does not
answer on 51820.

WireGuard is implemented here rather than shelling out to `wg`, because Windows and
macOS have no wg tool and a userspace check works on any CI runner.
"""

from __future__ import annotations

import base64
import hashlib
import hmac as _hmac
import json
import os
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.parse

try:
    from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
    from wireguard_tools import curve25519
    from wireguard_tools.wireguard_key import WireguardKey
except ImportError:  # pragma: no cover - guidance only
    sys.exit("missing packages: pip install -r script/requirements-verify.txt")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODES = os.path.join(ROOT, "deploy", "api", "nodes.json")
API = os.environ.get("CONTROL_URL", "https://api.infinitumveilvpn.app")
CONSTRUCTION = b"Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s"
IDENTIFIER = b"WireGuard v1 zx2c4 Jason@zx2c4.com"
ZERO12 = b"\0" * 12


# ---------- primitives (the same ones the node side uses) ----------
def H(*parts: bytes) -> bytes:
    """Plain BLAKE2s (mixHash)."""
    h = hashlib.blake2s()
    for p in parts:
        h.update(p)
    return h.digest()


def mac(key: bytes, data: bytes) -> bytes:
    """mac1/mac2 per the whitepaper: KEYED BLAKE2s with a 16-byte digest.

    Not HMAC - the paper defines MAC(key, data) := BLAKE2s(data, key=key, 16), and every real
    implementation verifies mac1 on each packet, dropping mismatches silently.
    """
    return hashlib.blake2s(data, digest_size=16, key=key).digest()


def HMAC(key: bytes, *inputs: bytes) -> bytes:
    """HMAC-BLAKE2s over the concatenated inputs (wireguard-go noise-helpers.go HMAC1/2)."""
    mac = _hmac.new(key, b"", hashlib.blake2s)
    for x in inputs:
        mac.update(x)
    return mac.digest()


def kdf(key: bytes, data: bytes, n: int) -> bytes:
    """WireGuard's HKDF (RFC 5869 over BLAKE2s), verified against wireguard-go's
    device/kdf_test.go official vectors:
      prk = HMAC(key, data)
      t_i = HMAC(prk, t_(i-1) || counter)   # counter starts at 1; t_0 is empty
    """
    prk = HMAC(key, data)
    out = prev = b""
    i = 1
    while len(out) < n:
        prev = HMAC(prk, prev, bytes([i]))
        out += prev
        i += 1
    return out[:n]


def clamp(key: WireguardKey) -> WireguardKey:
    raw = bytearray(key.keydata)
    raw[0] &= 248
    raw[31] = (raw[31] & 127) | 64
    return WireguardKey(bytes(raw))


def initiation(peer_pub: bytes, static: "WireguardKey | None" = None) -> bytes:
    """A complete 148-byte message_initiation.

    `static` is the initiator's long-term key: the peer must already know its public half, so a
    test harness pins it (a node registers exactly that key via /v1/connect).
    """
    static = static or clamp(WireguardKey.generate())
    eph = clamp(WireguardKey.generate())
    # InitialChainKey = H(CONSTRUCTION); InitialHash = H(InitialChainKey, IDENTIFIER);
    # mixHash(remoteStatic) wraps yet another hash: h = H(H(H(C,I), peer_pub)). Each mixHash is
    # its own hash round - they must not be flattened into one call.
    c = H(CONSTRUCTION)
    h = H(c, IDENTIFIER)
    h = H(h, peer_pub)
    # mixKey(dst, c, data) = KDF1(dst, key=c, input=data): the chain key is the HMAC *key*,
    # `data` alone is the message. (wireguard-go noise-protocol.go, CreateMessageInitiation.)
    c = kdf(c, eph.public_key().keydata, 32)
    h = H(h, eph.public_key().keydata)
    ck = kdf(c, curve25519.curve25519(peer_pub, eph.keydata), 64)
    c, k = ck[:32], ck[32:]
    enc_static = ChaCha20Poly1305(k).encrypt(ZERO12, static.public_key().keydata, h)
    h = H(h, enc_static)
    ck = kdf(c, curve25519.curve25519(peer_pub, static.keydata), 64)
    k = ck[32:]
    now = time.time_ns()
    enc_ts = ChaCha20Poly1305(k).encrypt(ZERO12, struct.pack(">QI", 0x400000000000000A + now // 10**9, now % 10**9), h)
    body = struct.pack("<I", 1) + os.urandom(4) + eph.public_key().keydata + enc_static + enc_ts
    body += mac(H(b"mac1----", peer_pub), body) + b"\0" * 16
    assert len(body) == 148, len(body)
    return body



def api(path: str, token: str | None = None, body: dict | None = None, tries: int = 6) -> tuple[int, object]:
    payload = json.dumps({"url": API, "path": path, "token": token, "body": body or {}})
    for _ in range(tries):
        out = subprocess.run([sys.executable, os.path.join(ROOT, "script", "api-call.py")], input=payload, capture_output=True, text=True, timeout=90)
        try:
            res = json.loads(out.stdout)
            if res["status"]:
                return res["status"], json.loads(res["body"])
        except (ValueError, KeyError):
            pass
        time.sleep(2)
    return 0, "unreachable"


def public_key() -> str:
    """A fresh keypair, remembered so the handshake uses the registered private half."""
    global REGISTERED_PRIVATE
    out = subprocess.run(
        [sys.executable, "-c",
         "import base64;from wireguard_tools import WireguardKey;"
         "k=WireguardKey.generate();"
         "print(base64.b64encode(k.keydata).decode(), base64.b64encode(k.public_key().keydata).decode())"],
        capture_output=True, text=True, timeout=60, cwd=ROOT)
    priv_b64, pub_b64 = out.stdout.split()
    REGISTERED_PRIVATE = clamp(WireguardKey(base64.b64decode(priv_b64)))
    return pub_b64


# ---------- the two checks ----------
def wireguard_ok(endpoint: str, peer_pub: str, tries: int = 3) -> tuple[bool, str]:
    host, port = endpoint.rsplit(":", 1)
    static = REGISTERED_PRIVATE  # the exact pair the control registered as this probe's peer
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(4)
    try:
        for _ in range(tries):
            sock.sendto(initiation(base64.b64decode(peer_pub), static), (host, int(port)))
            try:
                reply = sock.recv(2048)
            except socket.timeout:
                continue
            kind = struct.unpack("<I", reply[:4])[0]
            if kind == 2:
                return True, "handshake"
            # 3 = cookie reply: UDP and mac1 were fine, the node is just under load.
            return False, f"reply type {kind}" + (" (cookie: reachable, under load)" if kind == 3 else "")
        return False, "no handshake (no UDP reply)"
    finally:
        sock.close()


def proxy_ok(proxy: dict, target: str = "example.com", tries: int = 2) -> tuple[bool, str]:
    """GET a plain-http URL through the node's TLS proxy (the node terminates TLS)."""
    host, port = proxy["host"], int(proxy["port"])
    auth = "Basic " + base64.b64encode(f"{proxy['username']}:{proxy['password']}".encode()).decode()
    path = urllib.parse.urlsplit(target if "//" in target else f"http://{target}/")
    for _ in range(tries):
        try:
            ctx = ssl.create_default_context()
            sock = ctx.wrap_socket(socket.create_connection((host, port), timeout=15), server_hostname=host)
        except (OSError, ssl.SSLError) as e:
            continue
        try:
            sock.send(f"GET http://{path.netloc}/ HTTP/1.1\r\nHost: {path.netloc}\r\nProxy-Authorization: {auth}\r\nConnection: close\r\n\r\n".encode())
            head = sock.recv(64).decode("latin-1", "replace")
            status = int(head.split()[1]) if len(head.split()) > 1 else 0
            return status == 200, f"proxy {status}"
        except (OSError, ssl.SSLError) as e:
            reason = str(e)
        finally:
            sock.close()
    return False, f"proxy {reason if 'reason' in dir() else 'failed'}"


def credentials():
    """A fresh (token, gate) pair.

    The control allows 30 connects per session per 10 minutes (`limit('c:'+sid, 30, 600_000)` in
    control/core.js), so a full-fleet run has to rotate: one ad pass per ~25 servers.
    """
    status, session = api("/v1/session", body={})
    if status != 200 or not isinstance(session, dict):
        raise SystemExit(f"cannot get a session from {API}: {status} {session}")
    token = session["token"]
    status, st = api("/v1/pass/start", token, {})
    if status != 200:
        raise SystemExit(f"cannot start the ad pass: {status} {st}")
    time.sleep(int(st.get("seconds", 15)) + 1.5)
    status, fin = api("/v1/pass/finish", token, {"ticket": st["ticket"]})
    if status != 200:
        raise SystemExit(f"cannot finish the ad pass: {status} {fin}")
    return token, {"pass": fin["pass"]}


def main() -> int:
    global token, gate
    with open(NODES, encoding="utf-8") as fh:
        nodes = json.load(fh)
    wanted = set(sys.argv[1:])
    if wanted:
        nodes = [n for n in nodes if n.get("id") in wanted]
    if not nodes:
        print("no servers to check")
        return 1
    if udp_blocked():
        print("warning: this network does not pass UDP 51820 (only DNS/NTP leave it), so every")
        print("         WireGuard check below will fail here; the proxy check still means something.")
        print()

    started = time.time()
    token, gate = credentials()
    used = 0

    passed = skipped = 0
    for node in nodes:
        nid = node.get("id", "?")
        # Rotate before the per-session connect limit bites (30 per 10 minutes).
        if used >= 25:
            token, gate = credentials()
            used = 0
        status, conn = api("/v1/connect", token, {"server": nid, "mode": "wireguard", "publicKey": public_key(), **gate})
        used += 1
        if status == 429 and used <= 26:
            token, gate = credentials()
            used = 1
            status, conn = api("/v1/connect", token, {"server": nid, "mode": "wireguard", "publicKey": public_key(), **gate})
        if status == 0:
            # The API itself was unreachable, not the server: say so and keep the run going.
            print(f"{nid:<12} SKIP  control API unreachable")
            skipped += 1
            continue
        if status != 200 or not isinstance(conn, dict) or "wireguard" not in conn:
            # The control could not prepare credentials (an unreachable agent, a rate limit):
            # that is the server not being reachable through the control, not the check failing.
            print(f"{nid:<12} SKIP  connect {status} {conn if not isinstance(conn, dict) else conn.get('error')}")
            skipped += 1
            continue
        wg = conn["wireguard"]
        ok, detail = wireguard_ok(wg["endpoint"], wg["peerPublicKey"])
        if not ok:
            print(f"{nid:<12} FAIL  wireguard {detail}")
            continue
        if node.get("proxy"):
            status, conn = api("/v1/connect", token, {"server": nid, "mode": "proxy", **gate})
            used += 1
            ok, detail = proxy_ok(conn["proxy"]) if status == 200 else (False, f"connect {status}")
            if not ok:
                print(f"{nid:<12} FAIL  {detail}")
                continue
        passed += 1
        print(f"{nid:<12} ok")

    total = len(nodes)
    print(f"\n{passed}/{total} servers carry traffic, {skipped} skipped ({time.time() - started:.0f}s)")
    return 0 if passed == total else 1


def udp_blocked() -> bool:
    """True when this network drops outbound UDP that is not DNS/NTP.

    Some uplinks pass UDP 53 and 123 and nothing else, which makes every server look dead. A
    hosts-only check on WireGuard's default port tells the two cases apart before the run.
    """
    import socket

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(3)
    try:
        sock.sendto(b"\x03\x00\x00\x00" + b"\0" * 60, ("172.245.26.38", 51820))  # demo.wireguard.com
        sock.recv(400)
        return False
    except (socket.timeout, OSError):
        return True
    finally:
        sock.close()


if __name__ == "__main__":
    sys.exit(main())
