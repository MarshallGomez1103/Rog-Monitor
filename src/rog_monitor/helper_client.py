"""Client for the resident root helper (scripts/rog-helperd.py), like desktop/helper-client.js.

One JSON line out, one JSON line back over /run/rog-monitor/helper.sock. `None` means the
daemon could not be used (no socket, or the connection failed before the request went
out), so the caller runs the same helper through pkexec. A polkit "no" is an answer and is
returned as is. The fan path (`rog-ctl.sh fans-restart`) always stays on pkexec.
"""

from __future__ import annotations

import json
import os
import socket
import stat

SOCKET_PATH = "/run/rog-monitor/helper.sock"
DAEMON_HELPERS = ("rog-ctl.sh", "apply-power-control.sh", "apply-gpu-clocks.sh")
LIBEXEC = "/usr/local/libexec/rog-monitor"
MAX_REPLY = 4 * 1024 * 1024


def eligible(name: str, args) -> bool:
    args = [str(a) for a in args]
    return name in DAEMON_HELPERS and not (name == "rog-ctl.sh" and args[:1] == ["fans-restart"])


def available(name: str, args, socket_path: str = SOCKET_PATH) -> bool:
    if not eligible(name, args):
        return False
    try:
        return stat.S_ISSOCK(os.stat(socket_path).st_mode)
    except OSError:
        return False


def split_pkexec(argv, pkexec: str = "/usr/bin/pkexec", libexec: str = LIBEXEC):
    """(helper name, args) when argv is `pkexec <libexec>/<helper> ...`, else None."""
    if len(argv) < 2 or argv[0] != pkexec:
        return None
    path = str(argv[1])
    if os.path.dirname(path) != libexec.rstrip("/"):
        return None
    return os.path.basename(path), [str(a) for a in argv[2:]]


def request(name: str, args, timeout: float, socket_path: str = SOCKET_PATH):
    """(ok, text) like the TUI runner, or None to fall back to pkexec."""
    args = [str(a) for a in args]
    if not eligible(name, args):
        return None
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        try:
            s.connect(socket_path)
            s.sendall((json.dumps({"helper": name, "args": args}) + "\n").encode("utf-8"))
        except OSError:
            return None
        # a password prompt can take a while
        s.settimeout(timeout + 120)
        data = b""
        try:
            while not data.endswith(b"\n"):
                chunk = s.recv(65536)
                if not chunk:
                    break
                data += chunk
                if len(data) > MAX_REPLY:
                    return False, "helper reply too large"
        except OSError:
            return False, "helper timed out"
    finally:
        s.close()
    try:
        reply = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return False, "helper closed the connection" if not data else "bad helper reply"
    if not isinstance(reply, dict):
        return False, "bad helper reply"
    ok = reply.get("ok") is True
    text = str(reply.get("err") or reply.get("out") or "").strip()
    return ok, text
