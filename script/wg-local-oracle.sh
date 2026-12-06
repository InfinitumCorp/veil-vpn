#!/usr/bin/env bash
# Definitive initiator test against a REAL WireGuard implementation.
#
# Sets up a genuine wg0 interface on this host, points my initiator at it, then reads
# `wg show` for an updated handshake — proof that the 148-byte message parses under the
# reference implementation, independent of any firewall between here and a VEIL node.
set -euo pipefail

sudo apt-get install -y --quiet wireguard >/dev/null

PRIV=$(wg genkey)
PUB=$(printf '%s' "$PRIV" | wg pubkey)
# Write via sudo so the key lands where root can always read it (runner /tmp can be restricted).
sudo mkdir -p /etc/wireguard
printf '%s' "$PRIV" | sudo tee /etc/wireguard/oracle.key >/dev/null

sudo ip link add dev wg0 type wireguard
sudo ip addr add 10.99.0.1/24 dev wg0
sudo wg set wg0 listen-port 51820 private-key /etc/wireguard/oracle.key peer "$PUB" allowed-ips 10.99.0.2/32
sudo ip link set up dev wg0

# My initiator sends from the repo; give its ephemeral ~4s before reading the counters.
python3 -u script/wg-third-party-check.py 127.0.0.1 51820 "$PUB"
echo "--- wg show ---"
sudo wg show wg0
HS=$(sudo wg show wg0 latest-handshakes | awk '{print $2}')
RX=$(sudo wg show wg0 transfer | tail -1 | awk '{print $2}')
echo "latest-handshake=$HS received=$RX"
NOW=$(date +%s)
if [ "$HS" -gt $((NOW - 30)) ] && [ "$RX" -gt 148 ]; then
  echo "PASS: the real WireGuard accepted and decrypted our initiation"
  exit 0
fi
echo "FAIL: no valid initiation reached the real WireGuard implementation"
exit 1
