"""Fleet connections: one `ssh` per server, read-only (docs/fleet/spec.md).

A Link prepares the collector on its server (a version check, an upload only
when the copy there differs, a second check) and then reads the snapshot
stream. Network trouble is retried with backoff; a host key problem, a refused
key or a missing Python waits for the user. A Fleet runs many links and caps
how many connections open at the same time.
"""

import hashlib
import subprocess
import threading
import time

from . import fleet, fleet_basic

MIN_PYTHON = 310  # major*100 + minor: the collector needs Python 3.10+
STDERR_MAX = 16 * 1024

# Run on the server by its own Python: its version, then the collector's
# SHA-256 or "missing". Fixed text, the path is the only argument.
CHECK = (
    "import hashlib,sys\n"
    "print(sys.version_info[0]*100+sys.version_info[1])\n"
    "try:\n"
    "    print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())\n"
    "except OSError:\n"
    "    print('missing')\n"
)
_DIR = fleet.COLLECTOR_PATH.rsplit("/", 1)[0]
# $$ (the remote shell's pid) keeps two uploads at once from sharing a part file.
UPLOAD = (f"umask 077 && mkdir -p {_DIR} && cat > {fleet.COLLECTOR_PATH}.$$.part"
          f" && mv -f {fleet.COLLECTOR_PATH}.$$.part {fleet.COLLECTOR_PATH}")


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def _bounded(text):
    return (text or "")[-STDERR_MAX:]


class Link:
    """One server. `state` is idle, preparing, connecting, online or one of
    the error classes of fleet.classify_error."""

    def __init__(self, server, collector, ssh="ssh", known_hosts=fleet.KNOWN_HOSTS,
                 interval=2.0, python="python3", sleep=None, timeout=60):
        self.server = server
        self.collector = collector          # (local path, sha256 hex)
        self.ssh = ssh
        self.known_hosts = known_hosts
        self.interval = interval
        self.python = python
        self.timeout = timeout
        self.state = "idle"
        self.mode = None                    # "full" (the collector) or "basic" (sh + /proc)
        self.card = None
        self.snapshot = None
        self.error = ""
        self.since = time.time()
        self.bad_lines = 0
        self.attempts = 0
        self._stop = threading.Event()
        self._sleep = sleep or (lambda s: self._stop.wait(s))
        self._proc = None
        self._thread = None
        self._lock = threading.Lock()
        self.opening = None                 # a Fleet's semaphore, if any

    def _set(self, state, error=""):
        if state != self.state:
            self.since = time.time()
        self.state, self.error = state, error

    def _argv(self, remote):
        return fleet.ssh_argv(self.server, known_hosts=self.known_hosts, remote=remote, ssh=self.ssh)

    def _run(self, remote, stdin=None):
        try:
            done = subprocess.run(self._argv(remote), stdin=stdin or subprocess.DEVNULL,
                                  capture_output=True, text=True, timeout=self.timeout)
        except subprocess.TimeoutExpired:
            return 255, "", "ssh: connect: Connection timed out"
        except OSError as exc:
            return 255, "", f"ssh: {exc}"
        return done.returncode, done.stdout, _bounded(done.stderr)

    def _check(self):
        rc, out, err = self._run([self.python, "-c", CHECK, fleet.COLLECTOR_PATH])
        if rc != 0:
            return fleet.classify_error(rc, err), None
        lines = out.split()
        if len(lines) != 2 or not lines[0].isdigit():
            return "error", None
        if int(lines[0]) < MIN_PYTHON:
            return "no_python", None
        return "ok", lines[1]

    def prepare(self):
        """Make sure the server has our collector. Returns "ready", "basic" (no
        Python 3.10+ there: the sh + /proc mode) or an error state."""
        path, sha = self.collector
        state, remote_sha = self._check()
        if state == "no_python":
            return "basic"
        if state != "ok":
            return state
        if remote_sha == sha:
            return "ready"
        with open(path, "rb") as fh:
            rc, _out, err = self._run(["sh", "-c", UPLOAD], stdin=fh)
        if rc != 0:
            state = fleet.classify_error(rc, err)
            # A failed copy (disk full, a race) is worth another try, not "no Python".
            return state if state in ("host_key_changed", "host_key_unknown", "auth_failed",
                                      "unreachable") else "error"
        state, remote_sha = self._check()
        if state != "ok":
            return state
        return "ready" if remote_sha == sha else "error"

    def _stream(self, basic=False):
        remote = (fleet_basic.command(self.interval) if basic
                  else fleet.remote_command(self.interval, self.python))
        argv = self._argv(remote)
        try:
            proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True, bufsize=1)
        except OSError as exc:
            return "unreachable", str(exc)
        with self._lock:
            self._proc = proc
        errbuf = []
        reader = threading.Thread(target=lambda: errbuf.append(_bounded(proc.stderr.read())),
                                  daemon=True)
        reader.start()
        self._set("connecting")
        for line in proc.stdout:
            if self._stop.is_set():
                break
            try:
                snap = fleet.parse_line(line.rstrip("\n"))
            except ValueError:
                self.bad_lines += 1
                continue
            self.snapshot, self.card = snap, fleet.card(snap)
            if self.state != "online":
                self._set("online")
                self.attempts = 0
        if proc.poll() is None:
            proc.terminate()
        rc = proc.wait()
        reader.join(timeout=2)
        if self._stop.is_set():
            return "idle", ""
        err = errbuf[0] if errbuf else ""
        # A stream that ends cleanly still means the server went away.
        return (fleet.classify_error(rc, err) if rc else "unreachable"), err.strip()[-300:]

    def _loop(self):
        while not self._stop.is_set():
            self._set("preparing")
            if self.opening is not None:
                with self.opening:
                    state = self.prepare()
            else:
                state = self.prepare()
            err = ""
            if state in ("ready", "basic") and not self._stop.is_set():
                self.mode = "basic" if state == "basic" else "full"
                state, err = self._stream(basic=state == "basic")
            if self._stop.is_set():
                break
            self._set(state, err)
            if not fleet.should_retry(state):
                break
            delay = fleet.backoff(self.attempts)
            self.attempts += 1
            if self._sleep(delay):
                break
        if self._stop.is_set():
            self._set("idle")

    def start(self):
        if self.alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True,
                                        name=f"fleet-{self.server.alias}")
        self._thread.start()

    def stop(self):
        self._stop.set()
        with self._lock:
            proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass

    def alive(self):
        return self._thread is not None and self._thread.is_alive()

    def row(self):
        return {"alias": self.server.alias, "host": self.server.host, "state": self.state,
                "card": self.card, "since": self.since, "error": self.error,
                "tags": list(self.server.tags), "mode": self.mode}


class Fleet:
    """Every server of the fleet, at most `max_opening` connections opening at once."""

    def __init__(self, servers, collector, max_opening=16, **link_kw):
        self._link_kw = dict(link_kw, collector=collector)
        self.opening = threading.BoundedSemaphore(max_opening)
        self.links = [self._make(s) for s in servers]

    def _make(self, server):
        link = Link(server, **self._link_kw)
        link.opening = self.opening
        return link

    def start(self):
        for link in self.links:
            link.start()

    def stop(self):
        for link in self.links:
            link.stop()

    def rows(self):
        return [link.row() for link in self.links]

    def link(self, alias):
        for link in self.links:
            if link.server.alias == alias:
                return link
        return None

    def restart(self, alias):
        link = self.link(alias)
        if link is not None:
            link.stop()
            if link._thread is not None:
                link._thread.join(timeout=5)
            link.attempts = 0
            link.start()

    def scan_keys(self, alias, keyscan="ssh-keyscan", timeout=15):
        """[(type, key, fingerprint)] the server offers, for the user to compare."""
        link = self.link(alias)
        if link is None:
            return []
        try:
            out = subprocess.run(fleet.keyscan_argv(link.server, keyscan), capture_output=True,
                                 text=True, timeout=timeout, stdin=subprocess.DEVNULL).stdout
        except (OSError, subprocess.TimeoutExpired):
            return []
        return fleet.parse_keyscan(out)
