"""Serve `deploy/api/nodes.json` over the control API's read endpoints, locally.

The live Worker bundles its own copy of nodes.json, so a list change only appears in production
after a deploy (which needs a Cloudflare token). This serves the same `GET /v1/servers` and
`GET /v1/servers/:id` shapes from the working tree, so verification and a local control run can
happen before the deploy window.

Usage: python script/serve-nodes.mjs.py [port]
Then:  CONTROL_URL=http://127.0.0.1:8788 python script/verify-server.mjs.py
"""

import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODES = os.path.join(ROOT, "deploy", "api", "nodes.json")
STATUS_TTL = 30

# Assumed reachable: `online` here means "listed", not measured. The verifier measures.
_started = time.time()
_last = {"at": 0.0, "body": b"{}"}


def public(n: dict) -> dict:
    """The subset of a node the API publishes (no keys, no host names)."""
    modes = ["proxy", *[m for m in ("wireguard", "amneziawg", "ikev2", "openvpn", "vless",
                                    "vless-ws", "shadowsocks", "shadowsocks-ws") if m in n]]
    return {"id": n["id"], "city": n["city"], "country": n["country"], "flag": n["flag"],
            "region": n["region"], "load": 0, "online": True, "modes": modes,
            "tor": bool(n.get("tor"))}


def body() -> bytes:
    with open(NODES, encoding="utf-8") as fh:
        nodes = json.load(fh)
    return json.dumps({"servers": [public(n) for n in nodes],
                       "network": {"country": None, "recommend": "wireguard"}}).encode()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - stdlib name
        if self.path == "/v1/servers":
            if time.time() - _last["at"] > STATUS_TTL:
                _last["body"], _last["at"] = body(), time.time()
            self._send(200, _last["body"])
        elif self.path.startswith("/v1/servers/"):
            want = self.path.rsplit("/", 1)[-1]
            with open(NODES, encoding="utf-8") as fh:
                found = [public(n) for n in json.load(fh) if n["id"] == want]
            self._send(200 if found else 404, json.dumps(found[0] if found else {"error": "unknown_server"}).encode())
        elif self.path == "/healthz":
            self._send(200, b'{"ok":true}')
        else:
            self._send(404, b'{"error":"not_found"}')

    def _send(self, code: int, payload: bytes):
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("cache-control", "no-store")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8788
    with open(NODES, encoding="utf-8") as fh:
        total = len(json.load(fh))
    print(f"serving {total} nodes on 127.0.0.1:{port} (started {int(time.time() - _started)}s ago)", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
