#!/usr/bin/env python3
"""Brute-force the initiator variants against a live WireGuard server.

demo.wireguard.com answers on 51820 with either a response or a cookie. Whichever variant gets
*any* reply tells us where our reading of the noise spec diverges from the reference.
"""
import base64
import hashlib
import hmac as _hmac
import os
import socket
import struct
import sys
import time

from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

try:
    from wireguard_tools import curve25519
    from wireguard_tools.wireguard_key import WireguardKey

    def dh(priv: bytes, pub: bytes) -> bytes:
        return curve25519.curve25519(pub, priv)

    def pub_of(priv: bytes) -> bytes:
        return curve25519.curve25519_base(priv)

except ImportError:  # pragma: no cover
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey

    def dh(priv: bytes, pub: bytes) -> bytes:
        return X25519PrivateKey.from_private_bytes(priv).exchange(X25519PublicKey.from_public_bytes(pub))

    def pub_of(priv: bytes) -> bytes:
        return X25519PrivateKey.from_private_bytes(priv).public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)


from cryptography.hazmat.primitives import serialization  # noqa: E402

CONSTRUCTION = b"Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s"
IDENTIFIER = b"WireGuard v1 zx2c4 Jason@zx2c4.com"
LABEL_MAC1 = b"mac1----"
ZERO12 = b"\0" * 12


def H(*parts):
    h = hashlib.blake2s()
    for p in parts:
        h.update(p)
    return h.digest()


def HMAC(key, data):
    return _hmac.new(key, data, hashlib.blake2s).digest()


def MAC(key, data):
    # whitepaper MAC(): keyed BLAKE2s, 16-byte digest - not HMAC
    return hashlib.blake2s(data, digest_size=16, key=key).digest()


def KDF(key, data, n):
    out = t = b""
    i = 1
    while len(out) < n:
        t = HMAC(key, t + data + bytes([i]))
        out += t
        i += 1
    return out[:n]


def clamp(k):
    b = bytearray(k)
    b[0] &= 248
    b[31] = (b[31] & 127) | 64
    return bytes(b)


def tai64n():
    now = time.time_ns()
    return struct.pack(">QI", 0x400000000000000A + now // 10**9, now % 10**9)


def build(peer_pub, variant):
    """variant picks among readings of the spec; returns the 148-byte initiation."""
    static_priv = clamp(os.urandom(32))
    static_pub = pub_of(static_priv)
    eph_priv = clamp(os.urandom(32))
    eph_pub = pub_of(eph_priv)

    c = H(CONSTRUCTION)
    h = H(c, IDENTIFIER)
    h = H(h, peer_pub)

    if variant == "go":          # mixKey over ephemeral: key=chainKey, data=ephemeral
        c = KDF(c, eph_pub, 32)
        h = H(h, eph_pub)
    elif variant == "hash-first":
        h = H(h, eph_pub)
        c = KDF(c, c + eph_pub, 32)

    ck = KDF(c, dh(eph_priv, peer_pub), 64)
    c, k = ck[:32], ck[32:]
    enc_static = ChaCha20Poly1305(k).encrypt(ZERO12, static_pub, h)
    h = H(h, enc_static)

    ck = KDF(c, dh(static_priv, peer_pub), 64)
    c, k = ck[:32], ck[32:]

    if variant == "go":
        ts = tai64n()
    else:  # little-endian TAI64N-ish: still 12 bytes, different byte order
        now = time.time_ns()
        ts = struct.pack("<QI", 0x400000000000000A + now // 10**9, now % 10**9)

    enc_ts = ChaCha20Poly1305(k).encrypt(ZERO12, ts, h)

    body = struct.pack("<I", 1) + os.urandom(4) + eph_pub + enc_static + enc_ts
    assert len(body) == 116, len(body)
    body += MAC(H(LABEL_MAC1, peer_pub), body)
    body += b"\0" * 16
    return body


def probe(host, port, key_b64, variant):
    peer = base64.b64decode(key_b64)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(3)
    try:
        for _ in range(3):
            sock.sendto(build(peer, variant), (host, port))
            try:
                reply = sock.recv(2048)
                return kind_of(reply), len(reply)
            except socket.timeout:
                continue
        return None, 0
    finally:
        sock.close()


def kind_of(reply):
    return struct.unpack("<I", reply[:4])[0]


if __name__ == "__main__":
    host, port, key = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    for variant in ("go", "hash-first"):
        kind, size = probe(host, port, key, variant)
        name = {None: "no reply", 2: "HANDSHAKE RESPONSE", 3: "cookie reply"}.get(kind, f"type {kind}")
        print(f"{variant:11} -> {name} ({size}B)")
