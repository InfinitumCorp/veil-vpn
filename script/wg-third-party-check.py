"""One-shot WireGuard initiator check.

Default target is demo.wireguard.com, which publishes its interface key but requires the
initiator's key to be registered first (its /new-peer form) — an unregistered key gets silence,
which looks identical to a network fault. The local oracle (wg-local-oracle.sh) passes argv[4]
instead: its own kernel wg0 keypair plus our static private, so no registration round-trip is
needed and the packet path stays fully local.
"""
import base64
import importlib.util
import os
import socket
import struct
import sys

_here = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("veil_verify_server", os.path.join(_here, "verify-server.mjs.py"))
_vv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_vv)
initiation = _vv.initiation

host = sys.argv[1] if len(sys.argv) > 1 else "172.245.26.38"
port = int(sys.argv[2]) if len(sys.argv) > 2 else 51820
server_pub = sys.argv[3]                       # the interface we dial (mac1/AAD side)
static_priv_b64 = sys.argv[4] if len(sys.argv) > 4 else None   # our identity, if pre-registered

static = _vv.clamp(__import__("wireguard_tools").WireguardKey(base64.b64decode(static_priv_b64))) \
    if static_priv_b64 else None

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.settimeout(4)
for attempt in range(4):
    sock.sendto(initiation(base64.b64decode(server_pub), static), (host, port))
    try:
        reply = sock.recv(2048)
    except socket.timeout:
        continue
    kind = struct.unpack("<I", reply[:4])[0]
    if kind == 2:
        print("PASS: real WireGuard completed our handshake")
        sys.exit(0)
    if kind == 3:
        print("COOKIE REPLY: UDP reachable and mac1 accepted; server under load")
        sys.exit(2)
    print(f"reply type {kind}, {len(reply)} bytes")
    sys.exit(2)
print(f"FAIL: no UDP reply from {host}:{port}"
      + (" (key not registered with that server?)" if static is None else ""))
sys.exit(1)
