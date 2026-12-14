"""Opt-in bridge from the Flatpak sandbox to the host (docs/FLATPAK.md).

By default the Flatpak only monitors. A user who wants the privileged controls too runs

    flatpak override --user --talk-name=org.freedesktop.Flatpak io.github.marshallgomez1103.RogMonitor

which lets the app start commands on the host with ``flatpak-spawn --host``. Only then,
and only inside a Flatpak, this module:

* prefixes host commands (``pkexec``, ``busctl``) with ``flatpak-spawn --host``;
* checks the root-owned helpers in /usr/local/libexec/rog-monitor on the HOST (inside the
  sandbox /usr is the runtime), with the same rule as a host install.

Without the override nothing changes: commands run in the sandbox and fail as before.
The same rules live in desktop/flatpak-host.js for the desktop app.
"""

from __future__ import annotations

import configparser
import os
import subprocess
from pathlib import Path

FLATPAK_INFO = Path("/.flatpak-info")
SPAWN = "/usr/bin/flatpak-spawn"
BUS_NAME = "org.freedesktop.Flatpak"
_POLICIES = ("talk", "own")  # "see" only lists the name, it cannot call it


def bridge_enabled(env=None, info_path: Path = FLATPAK_INFO) -> bool:
    """True inside a Flatpak whose metadata lets it talk to org.freedesktop.Flatpak."""
    env = os.environ if env is None else env
    if not env.get("FLATPAK_ID"):
        return False
    cp = configparser.ConfigParser(interpolation=None, strict=False)
    cp.optionxform = str
    try:
        cp.read_string(Path(info_path).read_text(encoding="utf-8"))
    except (OSError, configparser.Error, UnicodeDecodeError):
        return False
    if not cp.has_section("Session Bus Policy"):
        return False
    return cp.get("Session Bus Policy", BUS_NAME, fallback="").strip() in _POLICIES


_cached: bool | None = None


def enabled() -> bool:
    """bridge_enabled() for this process, read once."""
    global _cached
    if _cached is None:
        _cached = bridge_enabled()
    return _cached


def host_argv(argv, bridge: bool | None = None) -> list[str]:
    """argv to run on the host when the bridge is on, else argv unchanged."""
    argv = [str(a) for a in argv]
    if bridge is None:
        bridge = enabled()
    return [SPAWN, "--host", *argv] if bridge else argv


def host_which(name: str, run=subprocess.run) -> str | None:
    """Path of a command on the host (like shutil.which), through flatpak-spawn --host."""
    try:
        r = run([SPAWN, "--host", "/bin/sh", "-c", 'command -v -- "$1"', "sh", str(name)],
                capture_output=True, text=True, timeout=5, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    out = r.stdout.strip()
    return out if r.returncode == 0 and out.startswith("/") else None


class HostStat:
    """The two fields the root-owned check needs."""

    def __init__(self, uid: int, mode: int):
        self.st_uid = uid
        self.st_mode = mode


class HostFS:
    """is_file / read_text / stat of HOST paths, through flatpak-spawn --host.

    Only plain, fixed commands (test, cat, stat) with an absolute path argument."""

    def __init__(self, run=subprocess.run, timeout: float = 5.0):
        self._run = run
        self._timeout = timeout

    def _call(self, *argv):
        return self._run([SPAWN, "--host", *argv], capture_output=True, text=True,
                         timeout=self._timeout, stdin=subprocess.DEVNULL)

    def is_file(self, path) -> bool:
        try:
            return self._call("/usr/bin/test", "-f", str(path)).returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def read_text(self, path) -> str:
        try:
            r = self._call("/usr/bin/cat", "--", str(path))
        except (OSError, subprocess.SubprocessError) as exc:
            raise OSError(str(exc)) from exc
        if r.returncode != 0:
            raise OSError(f"cannot read {path} on the host")
        return r.stdout

    def stat(self, path) -> HostStat:
        try:
            r = self._call("/usr/bin/stat", "-L", "-c", "%u %f", "--", str(path))
        except (OSError, subprocess.SubprocessError) as exc:
            raise OSError(str(exc)) from exc
        parts = r.stdout.split()
        if r.returncode != 0 or len(parts) != 2:
            raise OSError(f"cannot stat {path} on the host")
        try:
            return HostStat(int(parts[0]), int(parts[1], 16))
        except ValueError as exc:
            raise OSError(f"cannot stat {path} on the host") from exc


class LocalFS:
    """Same interface for paths in this process's own filesystem."""

    @staticmethod
    def is_file(path) -> bool:
        return Path(path).is_file()

    @staticmethod
    def read_text(path) -> str:
        return Path(path).read_text()

    @staticmethod
    def stat(path):
        return Path(path).stat()


def system_fs():
    """Where /usr/local/libexec/rog-monitor really is: the host with the bridge on."""
    return HostFS() if enabled() else LocalFS()
