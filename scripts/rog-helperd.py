#!/usr/bin/python3 -I
"""ROG Monitor resident root helper (one process instead of one pkexec per action).

Started by systemd from rog-monitor-helper.socket (socket activation) as root, it serves
/run/rog-monitor/helper.sock and exits after a short idle time. Each connection sends one
JSON line:

    {"helper": "rog-ctl.sh", "args": ["battery-limit", "80"]}

and gets one JSON line back:

    {"ok": true, "code": 0, "out": "...", "err": ""}
    {"ok": false, "denied": "not_authorized" | "dismissed" | "no_agent" | "error", "err": "..."}

Nothing here widens what root can do:
  * only three helpers are accepted, the same ones the polkit policy marks
    auth_admin_keep (rog-ctl.sh, apply-power-control.sh, apply-gpu-clocks.sh), and only
    their root-owned copies in /usr/local/libexec/rog-monitor; each helper still validates
    its own arguments exactly as under pkexec;
  * every request is authorized by polkit for the *calling process* (pkcheck with the
    peer's pid, start time and uid from SO_PEERCRED), with the same action ids and the
    same "program" detail pkexec would pass, so auth_admin_keep and the optional
    passwordless rule behave as before;
  * the helper runs with a fixed PATH, no stdin and a timeout.

Standard library only; runs with -I (no user site, no PYTHON* variables).
"""

import json
import os
import socket
import stat
import struct
import subprocess
import sys
import threading
import time

LIBEXEC = "/usr/local/libexec/rog-monitor"
PKCHECK = "/usr/bin/pkcheck"
POLICY = "/usr/share/polkit-1/actions/org.rogmonitor.helpers.policy"
SOCKET_PATH = "/run/rog-monitor/helper.sock"

# helper -> (polkit action id, timeout in seconds). Same set as the polkit policy's
# auth_admin_keep actions; fan calibration, asusd setup and safe mode stay on pkexec.
HELPERS = {
    "rog-ctl.sh": ("org.rogmonitor.ctl", 120),
    "apply-power-control.sh": ("org.rogmonitor.power-control", 60),
    "apply-gpu-clocks.sh": ("org.rogmonitor.gpu-clocks", 60),
}
GENERIC_ACTION = "org.freedesktop.policykit.exec"

MAX_REQUEST = 64 * 1024
MAX_ARGS = 32
MAX_ARG_LEN = 512
IDLE_EXIT_S = 120
MAX_CLIENTS = 4
HELPER_ENV = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8"}

PKCHECK_DENIED = {1: "not_authorized", 2: "no_agent", 3: "dismissed"}


def parse_request(raw):
    """Validated (helper, args) from one request line, or raise ValueError."""
    if len(raw) > MAX_REQUEST:
        raise ValueError("request too large")
    try:
        req = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ValueError("not JSON") from None
    if not isinstance(req, dict):
        raise ValueError("not an object")
    helper = req.get("helper")
    args = req.get("args", [])
    if not isinstance(helper, str) or helper not in HELPERS:
        raise ValueError("helper not allowed")
    if not isinstance(args, list) or len(args) > MAX_ARGS:
        raise ValueError("bad args")
    for a in args:
        if not isinstance(a, str) or len(a) > MAX_ARG_LEN or "\x00" in a:
            raise ValueError("bad args")
    return helper, args


def helper_path(helper, libexec=LIBEXEC, owner=0):
    """Absolute path of a root-owned, not group/other-writable helper, or None."""
    p = os.path.join(libexec, helper)
    try:
        st = os.lstat(p)
    except OSError:
        return None
    if not stat.S_ISREG(st.st_mode) or st.st_uid != owner:
        return None
    if st.st_mode & (stat.S_IWGRP | stat.S_IWOTH) or not st.st_mode & stat.S_IXUSR:
        return None
    return p


def peer_cred(conn):
    """(pid, uid, gid) of the connected process (SO_PEERCRED)."""
    data = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
    return struct.unpack("3i", data)


def start_time(pid, proc="/proc"):
    """Field 22 of /proc/<pid>/stat (start time in clock ticks), as polkit expects."""
    with open(os.path.join(proc, str(pid), "stat"), "rb") as f:
        data = f.read().decode("utf-8", "replace")
    rest = data[data.rindex(")") + 2:].split()
    return int(rest[19])


def action_for(helper, policy=POLICY):
    """The policy's own action id when the policy is installed, else pkexec's generic one."""
    return HELPERS[helper][0] if os.path.exists(policy) else GENERIC_ACTION


def pkcheck_argv(action, pid, start, uid, program, pkcheck=PKCHECK):
    return [pkcheck, "--action-id", action, "--process", f"{pid},{start},{uid}",
            "--allow-user-interaction", "--detail", "program", program]


def authorize(action, pid, start, uid, program, pkcheck=PKCHECK, runner=subprocess.run):
    """None when authorized, else the reason string."""
    try:
        r = runner(pkcheck_argv(action, pid, start, uid, program, pkcheck),
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                   env=HELPER_ENV, timeout=600, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return "error"
    if r.returncode == 0:
        return None
    return PKCHECK_DENIED.get(r.returncode, "error")


def handle(raw, pid, uid, *, libexec=LIBEXEC, policy=POLICY, pkcheck=PKCHECK, proc="/proc",
           runner=subprocess.run, owner=0):
    """Answer one request (dict). Pure apart from the injected runner / paths."""
    try:
        helper, args = parse_request(raw)
    except ValueError as e:
        return {"ok": False, "denied": "error", "err": str(e)}
    path = helper_path(helper, libexec, owner)
    if not path:
        return {"ok": False, "denied": "error", "err": f"{helper} is not installed as a root-owned helper"}
    try:
        start = start_time(pid, proc)
    except (OSError, ValueError, IndexError):
        return {"ok": False, "denied": "error", "err": "caller is gone"}
    reason = authorize(action_for(helper, policy), pid, start, uid, path, pkcheck, runner)
    if reason:
        return {"ok": False, "denied": reason, "err": f"not authorized ({reason})"}
    env = dict(HELPER_ENV, PKEXEC_UID=str(uid))
    try:
        r = runner([path, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                   stderr=subprocess.PIPE, env=env, timeout=HELPERS[helper][1], check=False)
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": 124, "out": "", "err": f"{helper} timed out"}
    except OSError as e:
        return {"ok": False, "code": 126, "out": "", "err": str(e)}
    out = r.stdout.decode("utf-8", "replace").strip()
    err = r.stderr.decode("utf-8", "replace").strip()
    return {"ok": r.returncode == 0, "code": r.returncode, "out": out, "err": err}


def read_line(conn):
    buf = b""
    while b"\n" not in buf and len(buf) <= MAX_REQUEST:
        chunk = conn.recv(4096)
        if not chunk:
            break
        buf += chunk
    return buf.split(b"\n", 1)[0]


class Server:
    def __init__(self, sock, **opts):
        self.sock = sock
        self.opts = opts
        self.last = time.monotonic()
        self.active = 0
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(MAX_CLIENTS)

    def serve_one(self, conn):
        try:
            conn.settimeout(10)
            pid, uid, _gid = peer_cred(conn)
            raw = read_line(conn)
            conn.settimeout(None)
            reply = handle(raw, pid, uid, **self.opts)
            conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))
        except OSError:
            pass
        finally:
            conn.close()
            with self.lock:
                self.active -= 1
                self.last = time.monotonic()
            self.slots.release()

    def run(self, idle=IDLE_EXIT_S):
        self.sock.settimeout(5)
        while True:
            try:
                conn, _ = self.sock.accept()
            except socket.timeout:
                with self.lock:
                    if self.active == 0 and time.monotonic() - self.last > idle:
                        return 0
                continue
            if not self.slots.acquire(blocking=False):
                conn.close()
                continue
            with self.lock:
                self.active += 1
            threading.Thread(target=self.serve_one, args=(conn,), daemon=True).start()


def listen_socket(path):
    """The socket systemd passed (LISTEN_FDS), or a new one at `path` (tests, manual runs)."""
    if os.environ.get("LISTEN_PID") == str(os.getpid()) and os.environ.get("LISTEN_FDS") == "1":
        return socket.socket(fileno=3)
    os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.bind(path)
    os.chmod(path, 0o666)
    s.listen(8)
    return s


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if os.geteuid() != 0 and "--test" not in argv:
        print("rog-helperd must run as root (it is started by rog-monitor-helper.socket)", file=sys.stderr)
        return 1
    opts = {}
    path = SOCKET_PATH
    idle = IDLE_EXIT_S
    if "--test" in argv:  # only for the test suite: everything under a temp dir
        i = argv.index("--test")
        base = argv[i + 1]
        path = os.path.join(base, "helper.sock")
        opts = {"libexec": os.path.join(base, "libexec"), "policy": os.path.join(base, "policy"),
                "pkcheck": os.path.join(base, "pkcheck"), "owner": os.geteuid()}
        idle = 3
    return Server(listen_socket(path), **opts).run(idle)


if __name__ == "__main__":
    sys.exit(main())
