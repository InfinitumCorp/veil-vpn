#!/usr/bin/env bash
# Decisive differential: capture the KERNEL's initiation and OURS, then decode both with one
# parser that prints every Noise intermediate. The step where they diverge is the bug.
set -euo pipefail
sudo apt-get install -y --quiet wireguard tcpdump >/dev/null

APRIV=$(wg genkey); APUB=$(printf '%s' "$APRIV" | wg pubkey)   # wgA = kernel initiator
BPRIV=$(wg genkey); BPUB=$(printf '%s' "$BPRIV" | wg pubkey)   # wgB = receiver
IPRIV=$(wg genkey); IPUB=$(printf '%s' "$IPRIV" | wg pubkey)   # our python initiator static

sudo mkdir -p /etc/wireguard
printf '%s' "$APRIV" | sudo tee /etc/wireguard/diff-a.key >/dev/null
printf '%s' "$BPRIV" | sudo tee /etc/wireguard/diff-b.key >/dev/null

# wgA: kernel initiator, peer = our python key
sudo ip link add dev wgA type wireguard
sudo ip addr add 10.98.0.1/24 dev wgA
sudo wg set wgA listen-port 51821 private-key /etc/wireguard/diff-a.key \
  peer "$IPUB" allowed-ips 10.99.2.2/32 endpoint 127.0.0.1:51820 persistent-keepalive 1
sudo ip link set up dev wgA

# wgB: kernel receiver, peer = wgA (so kernel handshakes succeed)
sudo ip link add dev wgB type wireguard
sudo ip addr add 10.99.0.1/24 dev wgB
sudo wg set wgB listen-port 51820 private-key /etc/wireguard/diff-b.key \
  peer "$APUB" allowed-ips 10.99.2.1/32
sudo ip link set up dev wgB

echo "wgA(pub)=$APUB  wgB(priv=$BPRIV pub=$BPUB)  ours(static priv=$IPRIV pub=$IPUB)"
echo "--- capturing on lo ---"
(sudo tcpdump -i lo -n -l -X 'udp port 51820' > /tmp/cap.txt 2>&1 &)
sleep 3

# Kernel sends its initiation immediately via keepalive to wgB.
# Our initiator then targets wgB's interface key with our own static.
IPUB_B64="$IPUB" IPRIV_B64="$IPRIV" BPUB_B64="$BPUB" python3 - <<'PY'
import base64, importlib.util, os, socket, struct
spec = importlib.util.spec_from_file_location("vv", "script/verify-server.mjs.py")
vv = importlib.util.module_from_spec(spec); spec.loader.exec_module(vv)
pub_b = base64.b64decode(os.environ["BPUB_B64"])
priv_i = vv.clamp(__import__("wireguard_tools").WireguardKey(base64.b64decode(os.environ["IPRIV_B64"])))
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3)
for _ in range(3):
    s.sendto(vv.initiation(pub_b, priv_i), ("127.0.0.1", 51820))
    try:
        d = s.recv(2048); print("ours got reply type", struct.unpack("<I", d[:4])[0]); break
    except socket.timeout:
        print("ours: timeout")
PY
sleep 5

sudo pkill tcpdump 2>/dev/null || true
sleep 1
sudo wg show wgA || true
sudo wg show wgB || true
echo "=== full capture ==="
sudo cat /tmp/cap.txt

# Decode captured frames: pull the two 148-byte initiations out of the hex dump and print
# every field + intermediates side by side.
cp /tmp/cap.txt /tmp/cap_copy.txt
chmod 644 /tmp/cap_copy.txt
python3 - <<PY
import base64, importlib.util, re
from wireguard_tools import WireguardKey
spec = importlib.util.spec_from_file_location("vv", "script/verify-server.mjs.py")
vv = importlib.util.module_from_spec(spec); spec.loader.exec_module(vv)

body = open("/tmp/cap_copy.txt", encoding="utf8", errors="replace").read()
frames = []
for m in re.finditer(r"0x0000:\s+((?:[0-9a-f]{4}\s+){4})", body):
    pass
# tcpdump -X prints per-line; reconstruct packets by following 'UDP, length 148' headers
lines = body.split("\n")
i = 0
pkts = []
while i < len(lines):
    if "UDP, length 148" in lines[i]:
        i += 1
        hexpart = ""
        while i < len(lines) and lines[i].strip().startswith("0x"):
            seg = "".join(re.findall(r"([0-9a-f]{4})(?=\s|$)", lines[i]))
            # skip the first 4 hex bytes? no: -X includes ethernet+ip+udp headers from offset 0
            hexpart += seg
            i += 1
        pkts.append(bytes.fromhex(hexpart))
    else:
        i += 1
# Each captured packet includes Ethernet(14)+IP(20)+UDP(8) headers before the WG message;
# find type-1 magic where the WG message starts and slice 148 bytes.
inits = []
for p in pkts:
    for off in range(0, min(len(p), 80)):
        if p[off:off+4] == b"\x01\x00\x00\x00" and len(p) - off >= 148:
            inits.append(p[off:off+148])
            break
print("decoded initiations:", len(inits))
bp = base64.b64decode("$BPUB")
for n, f in enumerate(inits[:3]):
    label = "kernel" if n == 0 else "ours"
    eph = f[8:40]
    es  = f[40:88]
    ets = f[88:116]
    mac = f[116:132]
    mac_key = vv.H(b"mac1----", bp)
    mac_ok = vv.mac(mac_key, f[:116]) == mac
    print(f"[{label}] sender={f[4:8].hex()} eph={eph.hex()[:16]}.. "
          f"enc_static={len(es)}B enc_ts={len(ets)}B mac1_ok={mac_ok}")
PY
