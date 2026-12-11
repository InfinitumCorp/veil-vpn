#!/usr/bin/env bash
# Definitive initiator test against REAL WireGuard on this host.
#
# Wiring (per the WireGuard spec):
#   kernel wg0 holds keypair A  (interface)
#   our initiator holds keypair B  (static identity)
#   kernel peer entry     = B.public   -> so an initiation signed by B matches a peer
#   probe targets         = A.public   (the interface we dial) with static = B.private
#
# An earlier revision added the interface's own key as the peer, which can never match, so even
# a byte-perfect initiation was silently dropped. This version keeps the two pairs distinct.
set -euo pipefail

sudo apt-get install -y --quiet wireguard >/dev/null

# --- keypair A: the kernel interface ---
AWPRIV=$(wg genkey)
AWPUB=$(printf '%s' "$AWPRIV" | wg pubkey)

# --- keypair B: our initiator's static identity ---
read -r BPRIV BPUB < <(python3 - <<'PY'
import base64, os
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives import serialization
raw = bytearray(os.urandom(32))
raw[0] &= 248
raw[31] = (raw[31] & 127) | 64
k = X25519PrivateKey.from_private_bytes(bytes(raw))
enc = serialization.Encoding.Raw
fmt = serialization.PublicFormat.Raw
print(base64.b64encode(bytes(raw)).decode(), base64.b64encode(k.public_key().public_bytes(enc, fmt)).decode())
PY
)

sudo mkdir -p /etc/wireguard
printf '%s' "$AWPRIV" | sudo tee /etc/wireguard/oracle.key >/dev/null

sudo ip link add dev wg0 type wireguard 2>/dev/null || { sudo ip link del dev wg0 || true; sudo ip link add dev wg0 type wireguard; }
sudo ip addr add 10.99.0.1/24 dev wg0 2>/dev/null || true
sudo wg set wg0 listen-port 51820 private-key /etc/wireguard/oracle.key \
  peer "$BPUB" allowed-ips 10.99.0.2/32
sudo ip link set up dev wg0

echo "interface(A)=$AWPUB"
echo "initiator(B)=$BPUB"

echo "--- probe: initiations at 127.0.0.1:51820 signed by B ---"
sudo apt-get install -y --quiet tcpdump >/dev/null
(sudo timeout 14 tcpdump -i lo -n udp port 51820 -c 4 > /tmp/capture.txt 2>&1 &)
sleep 2
PYEXIT=0
python3 -u script/wg-third-party-check.py 127.0.0.1 51820 "$AWPUB" "$BPRIV" || PYEXIT=$?
echo "--- python exit $PYEXIT ---"
sleep 3
echo "--- capture ---"
grep -E 'UDP|0x0010|length' /tmp/capture.txt | head -8 || true

echo "--- wg show ---"
sudo wg show wg0
HS=$(sudo wg show wg0 latest-handshakes | awk '{print $2}')
RX=$(sudo wg show wg0 transfer | tail -1 | awk '{print $2}')
NOW=$(date +%s)
if [ "${HS:-0}" -gt $((NOW - 90)) ] && [ "${RX:-0}" -ge 148 ]; then
  echo "PASS: real WireGuard accepted our initiation (handshake recorded)"
  exit 0
fi
echo "FAIL: no handshake recorded"
exit 1
