"""Fleet: watch many servers over SSH, read-only (docs/fleet/spec.md).

This module is the safe core, with no network and no processes of its own:
the server list and its file, the exact `ssh` command line, what an `ssh`
failure means, host keys (fingerprints, our own known_hosts file) and the
check of every line a server sends.

Security rules kept here (docs/fleet/security.md):
- keys only: `BatchMode=yes`, password and keyboard prompts off, and no field
  ever holds a password;
- `StrictHostKeyChecking=yes` against Rog-Monitor's own known_hosts file; a
  new key is accepted only by the user, a changed key stops the server;
- host, user and key path are checked so none can turn into an `ssh` option,
  the host comes after `--`, and the remote command is fixed in this file;
- what a server sends is untrusted: size limit, finite JSON only, strings
  cleaned of terminal escapes before they reach the screen.
"""

import base64
import binascii
import hashlib
import ipaddress
import json
import math
import os
import re
import shlex
import tempfile
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

from . import hw_names
from .config import CONFIG_DIR

FLEET_FILE = CONFIG_DIR / "fleet.json"
KNOWN_HOSTS = CONFIG_DIR / "fleet_known_hosts"
FILE_VERSION = 1

# Where the collector lives on the server, relative to the SSH user's home
# (the directory `ssh` starts the command in). Sprint 2 uploads it there.
COLLECTOR_PATH = ".cache/rog-monitor/rog-monitor.pyz"

MAX_LINE = 1 << 20          # one snapshot line; a real one is ~20 KB
MAX_TEXT = 80               # longest string shown on a card
BACKOFF_CAP = 300           # seconds between retries of a server that is down

_HOSTNAME = re.compile(r"[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,251}[A-Za-z0-9_])?\Z")
_USER = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}\Z")
_B64 = re.compile(r"[A-Za-z0-9+/]+={0,2}\Z")
KEY_TYPES = frozenset({
    "ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521", "sk-ssh-ed25519@openssh.com",
    "sk-ecdsa-sha2-nistp256@openssh.com",
})


def _check_host(host):
    if not isinstance(host, str):
        raise ValueError("host must be text")
    try:
        ipaddress.ip_address(host)
        return host
    except ValueError:
        pass
    if not _HOSTNAME.fullmatch(host):
        raise ValueError("invalid host")
    return host


def _check_user(user):
    if not isinstance(user, str) or not _USER.fullmatch(user):
        raise ValueError("invalid user")
    return user


def _check_port(port):
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("invalid port")
    return port


def _check_alias(alias):
    if not isinstance(alias, str):
        raise ValueError("alias must be text")
    alias = alias.strip()
    if not 1 <= len(alias) <= 64 or any(unicodedata.category(c)[0] == "C" for c in alias):
        raise ValueError("invalid alias")
    return alias


def _check_identity(path):
    if path is None:
        return None
    if (not isinstance(path, str) or not path or path.startswith("-") or len(path) > 4096
            or any(unicodedata.category(c) == "Cc" for c in path)):
        raise ValueError("invalid key path")
    return path


# Per-server alarm thresholds (story F-13). None turns one off for that server.
ALARM_DEFAULTS = {"cpu": 95, "ram": 90, "disk": 90, "temp": 90, "load": None, "down_min": 5}
_ALARM_RANGE = {"cpu": (1, 100), "ram": (1, 100), "disk": (1, 100), "temp": (1, 130),
                "load": (0.1, 1000), "down_min": (1, 1440)}


def _check_alarms(alarms):
    if alarms is None:
        return ()
    if not isinstance(alarms, dict):
        raise ValueError("alarms must be an object")
    out = []
    for key, value in alarms.items():
        if key not in _ALARM_RANGE:
            raise ValueError(f"unknown alarm {key!r}")
        lo, hi = _ALARM_RANGE[key]
        if value is not None and (type(value) not in (int, float) or not lo <= value <= hi):
            raise ValueError(f"invalid alarm {key}")
        out.append((key, value))
    return tuple(sorted(out))


def _check_tags(tags):
    if tags is None:
        return ()
    if not isinstance(tags, (list, tuple)) or len(tags) > 16:
        raise ValueError("invalid tags")
    return tuple(_check_alias(t)[:32] for t in tags)


@dataclass(frozen=True)
class Server:
    """One server of the fleet. There is no password field on purpose."""
    alias: str
    host: str
    user: str
    port: int = 22
    identity: str = None
    tags: tuple = field(default_factory=tuple)
    alarm_overrides: tuple = field(default_factory=tuple)

    @property
    def alarms(self):
        """Thresholds for this server: the fleet defaults with its own changes."""
        return dict(ALARM_DEFAULTS, **dict(self.alarm_overrides))

    @classmethod
    def from_dict(cls, data):
        if not isinstance(data, dict):
            raise ValueError("server must be an object")
        return cls(alias=_check_alias(data.get("alias")),
                   host=_check_host(data.get("host")),
                   user=_check_user(data.get("user")),
                   port=_check_port(data.get("port", 22)),
                   identity=_check_identity(data.get("identity")),
                   tags=_check_tags(data.get("tags")),
                   alarm_overrides=_check_alarms(data.get("alarms")))

    def to_dict(self):
        out = {"alias": self.alias, "host": self.host, "user": self.user, "port": self.port}
        if self.identity:
            out["identity"] = self.identity
        if self.tags:
            out["tags"] = list(self.tags)
        if self.alarm_overrides:
            out["alarms"] = dict(self.alarm_overrides)
        return out


# ---- fleet.json -------------------------------------------------------------

def _write_private(path, text):
    """Atomic write with mode 0600 from the first byte (mkstemp creates 0600)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def load(path=FLEET_FILE):
    """The servers in `path`. A missing or broken file is an empty fleet and a
    broken entry is skipped, so one bad line never hides the others."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    entries = data.get("servers") if isinstance(data, dict) else None
    out, seen = [], set()
    for entry in entries if isinstance(entries, list) else []:
        try:
            s = Server.from_dict(entry)
        except ValueError:
            continue
        if s.alias.casefold() not in seen:
            seen.add(s.alias.casefold())
            out.append(s)
    return out


def loses_entries(path=FLEET_FILE):
    """True when `path` holds something `load` leaves out: writing it back would erase it."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return False
    except (OSError, ValueError):
        return True
    entries = data.get("servers") if isinstance(data, dict) else None
    return not isinstance(entries, list) or len(load(path)) != len(entries)


def save(servers, path=FLEET_FILE):
    aliases = [s.alias.casefold() for s in servers]
    if len(aliases) != len(set(aliases)):
        raise ValueError("duplicate alias")
    body = {"version": FILE_VERSION, "servers": [s.to_dict() for s in servers]}
    _write_private(path, json.dumps(body, indent=2, ensure_ascii=False) + "\n")


# ---- the ssh command --------------------------------------------------------

def _opt_value(value):
    return f'"{value}"' if any(c.isspace() for c in value) else value


def ssh_argv(server, known_hosts=KNOWN_HOSTS, remote=None, ssh="ssh"):
    """The argument list for `ssh`. Every word is a separate argument (no local
    shell); the remote words are quoted for the remote shell."""
    opts = {
        "BatchMode": "yes",
        "PasswordAuthentication": "no",
        "KbdInteractiveAuthentication": "no",
        "StrictHostKeyChecking": "yes",
        "UserKnownHostsFile": _opt_value(str(known_hosts)),
        "UpdateHostKeys": "no",
        "ForwardAgent": "no",
        "ForwardX11": "no",
        "ClearAllForwardings": "yes",
        "ConnectTimeout": "10",
        "ServerAliveInterval": "15",
        "ServerAliveCountMax": "3",
        "LogLevel": "ERROR",
    }
    argv = [ssh, "-T"]
    if server.identity:
        argv += ["-i", server.identity]
        opts["IdentitiesOnly"] = "yes"
    for key, value in opts.items():
        argv += ["-o", f"{key}={value}"]
    argv += ["-p", str(server.port), "-l", server.user, "--", server.host]
    argv.append(shlex.join(remote if remote is not None else remote_command()))
    return argv


def remote_command(interval=2.0, python="python3"):
    """The one command a server is asked to run."""
    interval = min(max(float(interval), 0.5), 60.0)
    return [python, COLLECTOR_PATH, "--json-stream", "--interval", f"{interval:g}", "--no-gpu"]


def keyscan_argv(server, keyscan="ssh-keyscan"):
    return [keyscan, "-T", "5", "-p", str(server.port), "--", server.host]


def classify_error(returncode, stderr):
    """What an `ssh` exit means for the card: host_key_changed, host_key_unknown,
    auth_failed, no_python, unreachable or error."""
    text = stderr or ""
    if "REMOTE HOST IDENTIFICATION HAS CHANGED" in text:
        return "host_key_changed"
    if "host key is known" in text or "Host key verification failed" in text:
        return "host_key_unknown"
    if "Permission denied" in text or "Too many authentication failures" in text:
        return "auth_failed"
    if returncode == 127 or "command not found" in text or "No such file or directory" in text:
        return "no_python"
    if returncode == 255:
        return "unreachable"
    return "error"


_NO_RETRY = {"host_key_changed", "host_key_unknown", "auth_failed", "no_python"}


def should_retry(state):
    """Only network trouble is retried by itself; the rest waits for the user."""
    return state not in _NO_RETRY


def backoff(attempt):
    """Seconds before retry number `attempt` (0-based): 2, 4, 8... up to 5 min."""
    return min(BACKOFF_CAP, 2 ** (min(attempt, 16) + 1))


# ---- host keys --------------------------------------------------------------

def _key_blob(kind, key):
    if kind not in KEY_TYPES or not isinstance(key, str) or not _B64.fullmatch(key):
        raise ValueError("invalid host key")
    try:
        blob = base64.b64decode(key, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("invalid host key") from exc
    n = int.from_bytes(blob[:4], "big") if len(blob) >= 4 else -1
    if n <= 0 or blob[4:4 + n].decode("ascii", "replace") != kind:
        raise ValueError("host key type mismatch")
    return blob


def fingerprint(blob):
    """OpenSSH's SHA256:… form, the one `ssh-keygen -lf` and AWS show."""
    return "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")


def parse_keyscan(text):
    """[(type, base64 key, fingerprint)] from `ssh-keyscan` output."""
    out = []
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 3 or line.startswith("#"):
            continue
        kind, key = parts[1], parts[2]
        try:
            blob = _key_blob(kind, key)
        except ValueError:
            continue
        out.append((kind, key, fingerprint(blob)))
    return out


def host_pattern(server):
    return server.host if server.port == 22 else f"[{server.host}]:{server.port}"


def _known_lines(path):
    try:
        return Path(path).read_text(encoding="utf-8").splitlines()
    except OSError:
        return []


def accept_host_key(server, kind, key, path=KNOWN_HOSTS):
    """Add the key the user accepted. Only after they compared its fingerprint."""
    _key_blob(kind, key)
    line = f"{host_pattern(server)} {kind} {key}"
    lines = _known_lines(path)
    if line not in lines:
        _write_private(path, "\n".join(lines + [line]) + "\n")


def forget_host_key(server, path=KNOWN_HOSTS):
    pattern = host_pattern(server)
    lines = [ln for ln in _known_lines(path) if ln.split(" ", 1)[0] != pattern]
    _write_private(path, "\n".join(lines) + ("\n" if lines else ""))


# ---- what a server sends ----------------------------------------------------

def _no_constants(name):
    raise ValueError(f"non-finite number {name}")


def parse_line(line):
    """One snapshot from the server, or ValueError. Nothing here is trusted."""
    if not isinstance(line, str) or not line or len(line) > MAX_LINE:
        raise ValueError("bad line size")
    try:
        data = json.loads(line, parse_constant=_no_constants)
    except (ValueError, RecursionError) as exc:
        raise ValueError("not JSON") from exc
    if not isinstance(data, dict) or type(data.get("schema")) is not int or data["schema"] != 1:
        raise ValueError("expected a schema 1 snapshot")
    return data


def _num(value):
    if type(value) in (int, float) and math.isfinite(value):
        return value
    return None


def _text(value):
    if not isinstance(value, str):
        return None
    clean = "".join(c for c in value if unicodedata.category(c)[0] != "C")
    return clean.strip()[:MAX_TEXT] or None


def _get(data, *keys):
    for key in keys:
        data = data.get(key) if isinstance(data, dict) else None
    return data


def card(snap):
    """The few numbers a fleet card shows; each is a number or None."""
    disks = _get(snap, "sys", "disks")
    disks = disks if isinstance(disks, list) else []
    disk_pcts = [p for p in (_num(_get(d, "percent")) for d in disks) if p is not None]
    temps = [_num(_get(snap, "cpu", "package")), _num(_get(snap, "cpu", "max")),
             _num(_get(snap, "gpu", "active", "temp"))]
    temps += [_num(_get(d, "temp")) for d in disks]
    temps = [t for t in temps if t is not None]
    load_avg = _get(snap, "sys", "load")
    load_avg = load_avg if isinstance(load_avg, list) else []
    uptime = _num(_get(snap, "sys", "uptime_s"))
    return {
        "cpu": _num(_get(snap, "cpu", "usage")),
        "ram": _num(_get(snap, "sys", "ram_percent")),
        "disk": max(disk_pcts) if disk_pcts else None,
        "temp": max(temps) if temps else None,
        "load": _num(load_avg[0]) if load_avg else None,
        "uptime_h": uptime / 3600 if uptime is not None else None,
        "model": hw_names.clean(_text(_get(snap, "cpu", "model"))),
        "version": _text(snap.get("version")),
    }
