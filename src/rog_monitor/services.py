"""The systemd services and autostart applications of this computer, read only.

The desktop app calls this when it needs the list:

    python -m rog_monitor.services --json

and reads one JSON line: ``{"ok": true, "partial": [...], "services": [...], "autostart": [...]}``,
or ``{"ok": false, "code": "services_unavailable", "err": ...}`` when nothing could be read.
``partial`` names what is incomplete: ``system``, ``user`` or ``autostart``.

It only lists: nothing is started, stopped, enabled or disabled. A path inside a description or
a name is cut down to its last part, so no private folder reaches the page.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys

from . import flatpak_host

TIMEOUT_S = 5
MAX_ENTRY_CHARS = 65536
SCOPES = (("system", ()), ("user", ("--user",)))
# Free text does not say where a path with spaces ends, so a path runs to the last "/" before the
# next path, option or URL: a few words can be lost, a folder name is not shown.
_PATH = re.compile(r"""
    (?P<url>\b(?!file:)[a-z][a-z0-9+.-]{0,30}://[^\s/'"(),;=]+(?:(?!(?:/var)?/home/|~/)[^\s'"(),;=:])*)
  | (?: (?P<option>(?<![\w/.~-])-[\w-]+)/+            # -I/usr/include
      | (?<![\w/.~])(?:file://[^\s/]*|[~$][\w.-]*)?/+  # "TCP/IP" does not start a path
      | (?:/var)?/home/+ | ~/+                         # a home folder does, anywhere
    ) (?=[^\s/'"(),;=:])
    (?:(?:(?![\s(,;=:]['"]?[/~]|\s-\S|\s[a-z][a-z0-9+.-]{0,30}://).)*/)?
    [^\s/'"),;=:]*""", re.VERBOSE | re.IGNORECASE)


def _scrubber():
    """A function that takes private paths out of a free text."""
    home = os.path.expanduser("~")
    # Fedora Atomic writes the same home as /home/x and as /var/home/x.
    roots = {re.sub(r"^/var(?=/)", "", p).rstrip("/") for p in (home, os.path.realpath(home))}
    patterns = [re.compile(r"(?:/var)?" + re.escape(root) + r"(?![\w-])")
                for root in sorted(roots, key=len, reverse=True) if root]

    def clean(text) -> str:
        text = str(text or "")
        for pattern in patterns:
            text = pattern.sub("~", text)
        return _PATH.sub(lambda m: m["url"] or (m["option"] or "") + m.group().rstrip("/").rsplit("/", 1)[-1], text)

    return clean


def _systemctl(scope_args, verb, *options):
    """The rows of one ``systemctl list-*`` command, or None when it could not be read."""
    argv = ["systemctl", *scope_args, verb, "--type=service", *options, "--output=json"]
    try:
        r = subprocess.run(flatpak_host.host_argv(argv), capture_output=True, encoding="utf-8",
                           errors="replace", timeout=TIMEOUT_S, stdin=subprocess.DEVNULL)
        rows = json.loads(r.stdout) if r.returncode == 0 else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else None


def read_services(clean):
    """(rows of both scopes, the scopes that are incomplete, how many could not be listed)."""
    services, partial, unlisted = [], [], 0
    for scope, scope_args in SCOPES:
        units = _systemctl(scope_args, "list-units", "--all")
        files = None
        if units is None:
            unlisted += 1
        else:
            files = _systemctl(scope_args, "list-unit-files")
        if files is None:
            partial.append(scope)
        states = {f["unit_file"]: f.get("state") for f in files or [] if isinstance(f.get("unit_file"), str)}
        for unit in units or []:
            name = unit.get("unit")
            # A unit that another one only mentions is not installed; a running one still counts.
            if not isinstance(name, str) or (unit.get("load"), unit.get("active")) == ("not-found", "inactive"):
                continue
            state = states.get(name)
            services.append({"id": name, "scope": scope, "description": clean(unit.get("description")),
                             "active": str(unit.get("active") or ""), "sub": str(unit.get("sub") or ""),
                             "enabled": state if isinstance(state, str) else None})
    return services, partial, unlisted


def _autostart_dirs():
    """(scope, folder) pairs, the one that wins a repeated file name first (XDG autostart)."""
    user = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    system = (os.environ.get("XDG_CONFIG_DIRS") or "/etc/xdg").split(os.pathsep)
    return [("user", os.path.join(user, "autostart")),
            *(("system", os.path.join(d, "autostart")) for d in system if os.path.isabs(d))]


def _desktop_entry(path) -> dict:
    """The keys of the [Desktop Entry] group; empty when the file has none."""
    with open(path, encoding="utf-8-sig", errors="replace") as handle:
        lines = handle.read(MAX_ENTRY_CHARS).split("\n")
    keys, inside = {}, False
    for line in map(str.strip, lines):
        if line.startswith("["):
            inside = line == "[Desktop Entry]"
        elif inside:
            key, sep, value = line.partition("=")
            if sep:
                keys[key.rstrip()] = value.lstrip()
    return keys


def read_autostart(clean):
    """(entries, whether something could not be read, whether any folder could be listed)."""
    if flatpak_host.FLATPAK_INFO.exists():
        return [], True, False  # the sandbox does not see the autostart folders of the host
    entries, seen, failed, listed = [], set(), False, False
    for scope, folder in _autostart_dirs():
        try:
            with os.scandir(folder) as found:
                items = sorted(found, key=lambda item: item.name)
        except FileNotFoundError:
            continue
        except OSError:
            failed = True
            continue
        listed = True
        for item in items:
            if not item.name.endswith(".desktop") or item.name in seen:
                continue
            seen.add(item.name)  # even when unusable: it still hides the file of a later folder
            try:
                keys = _desktop_entry(item.path) if item.is_file() else {}
            except OSError:
                failed = True
                continue
            if not keys:
                continue
            # A name that is not UTF-8 would make the whole reply unreadable for the app.
            ident = os.fsencode(item.name).decode("utf-8", "replace")
            enabled = (keys.get("Hidden", "").lower() != "true"
                       and keys.get("X-GNOME-Autostart-enabled", "").lower() != "false")
            entries.append({"id": ident, "name": clean(keys.get("Name") or ident[:-len(".desktop")]),
                            "enabled": enabled, "scope": scope})
    return entries, failed, listed


def read() -> dict:
    clean = _scrubber()
    services, partial, unlisted = read_services(clean)
    autostart, failed, listed = read_autostart(clean)
    if unlisted == len(SCOPES) and not listed:
        return {"ok": False, "code": "services_unavailable", "err": "no service or autostart list could be read"}
    if failed:
        partial.append("autostart")
    return {"ok": True, "partial": partial, "services": services, "autostart": autostart}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rog_monitor.services",
                                     description="List services and autostart applications (changes nothing).")
    parser.add_argument("--json", action="store_true", help="print the list as JSON")
    parser.parse_args(argv)
    print(json.dumps(read()))
    return 0  # the answer is the JSON line; the apps read it only on exit code 0


if __name__ == "__main__":
    sys.exit(main())
