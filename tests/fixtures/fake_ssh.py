#!/usr/bin/env python3
"""A stand-in for OpenSSH in the fleet tests: no network.

FAKE_SSH_MODE picks what the "server" does:
  ok        run the remote command with `sh -c` in FAKE_SSH_HOME (the server's home)
  unknown   first connection, host key not known (exit 255)
  changed   host key changed (exit 255)
  auth      key refused (exit 255)
  refused   connection refused (exit 255)
Every argv is appended to FAKE_SSH_LOG as one JSON line.
"""
import json
import os
import subprocess
import sys

argv = sys.argv[1:]
log = os.environ.get("FAKE_SSH_LOG")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(argv) + "\n")
mode = os.environ.get("FAKE_SSH_MODE", "ok")
errors = {
    "unknown": "No ED25519 host key is known for h and you have requested strict checking.\n"
               "Host key verification failed.\n",
    "changed": "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n"
               "Host key verification failed.\n",
    "auth": "u@h: Permission denied (publickey,password).\n",
    "refused": "ssh: connect to host h port 22: Connection refused\n",
}
if mode in errors:
    sys.stderr.write(errors[mode])
    sys.exit(255)
# Each host has its own home, like real servers.
host = argv[argv.index("--") + 1] if "--" in argv else "default"
home = os.path.join(os.environ["FAKE_SSH_HOME"], "" if host == "10.0.0.5" else host)
os.makedirs(home, exist_ok=True)
sys.exit(subprocess.call(["sh", "-c", argv[-1]], cwd=home))
