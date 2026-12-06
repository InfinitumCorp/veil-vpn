"""One-shot third-party check: my WireGuard initiator against demo.wireguard.com.

demo.wireguard.com publishes its server key on its config page and answers handshakes on
51820-51822. A reply of type 2 proves this file's Noise_IKpsk2 implementation is correct, which
separates "the verifier is wrong" from "the VEIL nodes' WireGuard is broken" — the two look
identical when both fail. Run from any network with open UDP egress.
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

DEMO = (sys.argv[1] if len(sys.argv) > 1 else "172.245.26.38",
        int(sys.argv[2]) if len(sys.argv) > 2 else 51820)
# demo.wireguard.com publishes this key in its own client config; the local oracle passes its own.
KEY = sys.argv[3] if len(sys.argv) > 3 else "HIgo9xNzJMWLKASShiTqIybxZ0U3wGLiUeJ1PKf8ykw="

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.settimeout(4)
for attempt in range(4):
    sock.sendto(initiation(base64.b64decode(KEY)), DEMO)
    try:
        reply = sock.recv(2048)
    except socket.timeout:
        continue
    kind = struct.unpack("<I", reply[:4])[0]
    if kind == 2:
        print("PASS: a third-party WireGuard server completed our handshake")
        sys.exit(0)
    print(f"a reply came back (type {kind}, {len(reply)} bytes) but not a handshake response")
    sys.exit(2)
print("FAIL: no UDP reply from demo.wireguard.com either - the network or the initiator is wrong")
sys.exit(1)
