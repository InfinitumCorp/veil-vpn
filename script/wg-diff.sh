#!/usr/bin/env bash
# Ground-truth diff: let the KERNEL generate an initiation, capture both it and ours on lo,
# then print them side by side for byte-level comparison.
set -euo pipefail
sudo apt-get install -y --quiet wireguard tcpdump >/dev/null

# Interfaces: wgA (dialer, kernel-generated initiation) and wgB (receiver)
APRIV=$(wg genkey); APUB=$(printf '%s' "$APRIV" | wg pubkey)
BPRIV=$(wg genkey); BPUB=$(printf '%s' "$BPRIV" | wg pubkey)
CP=/etc/wireguard/diff-a.key; printf '%s' "$APRIV" | sudo tee "$CP" >/dev/null
BP=/etc/wireguard/diff-b.key; printf '%s' "$BPRIV" | sudo tee "$BP" >/dev/null

read -r IPRIV IPUB < <(python3 - <<PY
import base64, os
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives import serialization
raw = bytearray(os.urandom(32)); raw[0] &= 248; raw[31] = (raw[31] & 127) | 64
k = X25519PrivateKey.from_private_bytes(bytes(raw))
enc = serialization.Encoding.Raw; fmt = serialization.PublicFormat.Raw
print(base64.b64encode(bytes(raw)).decode(), base64.b64encode(k.public_key().public_bytes(enc, fmt)).decode())
PY
)

sudo ip link add dev wgA type wireguard
sudo ip addr add 10.98.0.1/24 dev wgA
sudo wg set wgA listen-port 51821 private-key "$CP" peer "$BPUB" allowed-ips 10.99.1.2/32 endpoint 127.0.0.1:51820 persistent-keepalive 1
sudo ip link set up dev wgA

sudo ip link add dev wgB type wireguard
sudo ip addr add 10.99.1.1/24 dev wgB
sudo wg set wgB listen-port 51820 private-key "$BP" peer "$APUB" allowed-ips 10.99.0.2/32
sudo ip link set up dev wgB

echo "--- captured kernel-vs-ours on port 51820/51821 ---"
(sudo timeout 16 tcpdump -i lo -n -X 'udp port 51820 or udp port 51821' -c 6 > /tmp/cap.txt 2>&1 &)
sleep 2

# our initiator: target = wgB interface key, signed by our python static key (IPRIV)
IPUB_B64="$IPUB" IPRIV_B64="$IPRIV" python3 - <<'PY'
import base64, importlib.util, os, socket, struct, sys
spec = importlib.util.spec_from_file_location("vv", "script/verify-server.mjs.py")
vv = importlib.util.module_from_spec(spec); spec.loader.exec_module(vv)
pub_b = base64.b64decode(os.environ["IPUB_B64"])
priv_i = vv.clamp(__import__("wireguard_tools").WireguardKey(base64.b64decode(os.environ["IPRIV_B64"])))
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3)
for _ in range(3):
    s.sendto(vv.initiation(pub_b, priv_i), ("127.0.0.1", 51820))
    try:
        d = s.recv(2048); print("ours got reply type", struct.unpack("<I", d[:4])[0], len(d)); break
    except socket.timeout:
        print("ours: timeout")
PY
sleep 4

sudo wg show wgA || true
sudo wg show wgB || true
echo "=== full capture ==="
cat /tmp/cap.txt
