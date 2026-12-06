"""One-shot third-party check: my WireGuard initiator against demo.wireguard.com.

demo.wireguard.com publishes its server key on its config page and answers handshakes on
51820-51822. A reply of type 2 proves this file's Noise_IKpsk2 implementation is correct, which
separates "the verifier is wrong" from "the VEIL nodes' WireGuard is broken" — the two look
identical when both fail. Run from any network with open UDP egress.
"""
import base64
import socket
import struct
import sys

from verify_server import initiation

DEMO = ("172.245.26.38", 51820)
# The key demo.wireguard.com publishes in its own client config.
DEMO_KEY = "HIgo9xNzJMWLKASShiTqIybxZ0U3wGLiUeJ1PKf8ykw="

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.settimeout(4)
for attempt in range(4):
    sock.sendto(initiation(base64.b64decode(DEMO_KEY)), DEMO)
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
