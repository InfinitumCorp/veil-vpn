"""One JSON POST to the control API, reusing `verify-server.mjs.py`'s call shape.

Reads {"url", "path", "token", "body"} on stdin, writes {"status", "body"} on stdout. Python's
own TLS stack resets against Cloudflare from some Windows hosts, which is why this exists as a
separate process that can fall back to urllib only when fetch has already failed.
"""

import json
import sys
import urllib.request

call = json.load(sys.stdin)
headers = {"content-type": "application/json", "user-agent": "veil-verify/1"}
if call.get("token"):
    headers["authorization"] = "Bearer " + call["token"]

request = urllib.request.Request(
    call["url"] + call["path"], method="POST",
    data=json.dumps(call.get("body") or {}).encode(), headers=headers,
)
try:
    with urllib.request.urlopen(request, timeout=60) as response:
        out = {"status": response.status, "body": response.read().decode()}
except urllib.error.HTTPError as err:  # a 4xx/5xx is a real answer, not a transport failure
    out = {"status": err.code, "body": err.read().decode(errors="replace")}
except Exception as err:  # noqa: BLE001 - transport failure, caller retries
    out = {"status": 0, "body": type(err).__name__}

json.dump(out, sys.stdout)
