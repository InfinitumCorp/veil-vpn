"""One JSON POST to the control API, used by verify-server.mjs.py.

Reads {"url", "path", "token", "body"} on stdin, writes {"status", "body"} on stdout.

Transport preference is Node's fetch: some networks' Cloudflare edge answers Python's urllib
with 403 challenges while Node passes, and Windows TLS resets hit urllib too. Falls back to
urllib where Node is absent.
"""

import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request

NODE_FETCH = r"""
const a = JSON.parse(require('fs').readFileSync(0, 'utf8'));
fetch(a.url + a.path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'veil-verify/1',
             ...(a.token ? { authorization: 'Bearer ' + a.token } : {}) },
  body: JSON.stringify(a.body || {}),
}).then(async r => {
  process.stdout.write(JSON.stringify({ status: r.status, body: await r.text() }));
}).catch(e => {
  process.stdout.write(JSON.stringify({ status: 0, body: String(e.cause?.code || e.message) }));
});
"""


def via_node(call):
    out = subprocess.run(["node", "-e", NODE_FETCH], input=json.dumps(call),
                         capture_output=True, text=True, timeout=90)
    return json.loads(out.stdout)


def via_urllib(call):
    headers = {"content-type": "application/json", "user-agent": "veil-verify/1"}
    if call.get("token"):
        headers["authorization"] = "Bearer " + call["token"]
    request = urllib.request.Request(call["url"] + call["path"], method="POST",
                                     data=json.dumps(call.get("body") or {}).encode(), headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return {"status": response.status, "body": response.read().decode()}
    except urllib.error.HTTPError as err:  # a 4xx/5xx is an answer, not a transport failure
        return {"status": err.code, "body": err.read().decode(errors="replace")}
    except Exception as err:  # noqa: BLE001 - transport failure, caller retries
        return {"status": 0, "body": type(err).__name__}


call = json.load(sys.stdin)
if shutil.which("node"):
    result = via_node(call)
else:
    result = via_urllib(call)

json.dump(result, sys.stdout)
