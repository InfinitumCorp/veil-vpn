"""Offline WireGuard initiation decoder - reads captured frames from tlogs/diff7.log.

Established so far (2026-12-06):
  frames 0,2,4 = ours   (src port 44999)
  frames 1,3,5 = kernel (src port 51821)

KNOWN-GOOD fact: kernel initiations were accepted by their intended peer
(`wg show` recorded handshakes), while ours were dropped. BOTH fail to decrypt here under the
chain [c=H(CONSTRUCTION); h=H(c,ID); h=H(h,remote_pub); k=(KDF(c,dh(eph,rpriv)))[32:],
AAD=h] - which means our CHAIN differs from real WireGuard's even for the reference packets.
The next session should extend this script: brute-force h-order variants (mixHash before vs
after mixKey; chaining InitialHash = H(H(C,I)) vs H(C,I)) until the KERNEL frame opens. Whichever
variant opens it is WireGuard's actual order; port that into script/verify-server.mjs.py.
"""
import base64
import hashlib
import hmac as _hmac
import itertools
import re

LOG = r"C:\Users\1\Documents\deepseek-harness\default-workspace\tlogs\diff7.log"
raw = open(LOG, encoding="utf-16-le", errors="replace").read()

kline = next(l for l in raw.split("\n") if "wgA(pub)=" in l)
kp = kline[kline.index("wgA(pub)="):]


def val(marker):
    i = kp.index(marker) + len(marker)
    return base64.b64decode(re.match(r"[A-Za-z0-9+/=]{43}=", kp[i:]).group(0))


WG_A_PRIV = None  # not logged this run; wgB priv and ours priv are
WG_B_PUB = val("pub=") if False else None

frames = []
cur = None
flows = []
for line in raw.split("\n"):
    fm = re.search(r"IP ([0-9.]+)\.(\d+) > ", line)
    if "UDP, length 148" in line:
        fm2 = re.search(r"IP [0-9.]+\.(\d+) > [0-9.]+\.(\d+): UDP, length 148", line)
        if cur and len(cur) >= 296:
            frames.append((fm2.group(2), bytes.fromhex(cur)))
        cur = ""
        continue
    m = re.search(r"0x00[0-9a-f]{2}:\s+((?:[0-9a-f]{4}\s+){2,8})", line)
    if m and cur is not None:
        cur += re.sub(r"\s+", "", m.group(1))
if cur and len(cur) >= 296:
    fm2 = re.search(r"IP [0-9.]+\.(\d+)", raw[-4000:])
    frames.append(("?", bytes.fromhex(cur)))

print("frames with src ports:", [(p, len(f)) for p, f in frames])

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305


def H(*parts):
    h = hashlib.blake2s()
    for p in parts:
        h.update(p)
    return h.digest()


def KDF1(key, data):
    return _hmac.new(key, data + b"\x01", hashlib.blake2s).digest()


def DH(priv, pub):
    return X25519PrivateKey.from_private_bytes(priv).exchange(X25519PublicKey.from_public_bytes(pub))


CONSTRUCTION = b"Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s"
IDENTIFIER = b"WireGuard v1 zx2c4 Jason@zx2c4.com"
ZERO12 = b"\0" * 12


def try_open(enc_static, eph_pub, recv_priv, variant):
    """Brute-force hash/KDF orderings until the kernel frame opens."""
    c_base = H(CONSTRUCTION)
    id_hash_variants = {
        "H(C,I)": H(c_base, IDENTIFIER),
        "flat": H(CONSTRUCTION, IDENTIFIER),
    }
    for hname, h_base in id_hash_variants.items():
        for order in ("key-then-hash", "hash-then-key"):
            for aad_mode in ("hash-includes-eph", "separate"):
                if order == "key-then-hash":
                    c = KDF1(h_base if False else c_base, eph_pub) if False else KDF1(
                        H(c_base, IDENTIFIER), eph_pub)
                # keep simple: two orders
                if order == "key-then-hash":
                    c = _hmac.new(id_hash_variants[hname], eph_pub + b"\x01",
                                  hashlib.blake2s).digest()
                    h = H(id_hash_variants[hname], eph_pub)
                else:
                    h = H(id_hash_variants[hname], eph_pub)
                    c = _hmac.new(id_hash_variants[hname], eph_pub + b"\x01",
                                  hashlib.blake2s).digest()
                ss = DH(recv_priv, eph_pub)
                ck = _hmac.new(c, ss + b"\x01", hashlib.blake2s).digest()[:32]
                hh = H(h, enc_static) if aad_mode == "separate" else h
                k2_pair = _hmac.new(ck, b"\x02", hashlib.blake2s).digest()
                key = k2_pair[:32]
                # need second dh; caller supplies static DH via closure
                yield f"{hname}/{order}/{aad_mode}", ck, hh, key


print("variant framework ready")
