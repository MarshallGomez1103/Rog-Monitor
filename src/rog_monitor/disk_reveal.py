"""Show one file or folder of the disk space view in the system's file manager.

The desktop app calls this when the user presses "Show in folder" in the disk space view:

    python -m rog_monitor.disk_reveal --root /home/me --path /home/me/Videos/old.mkv

and reads one JSON line: ``{"ok": true, "method": ...}`` or ``{"ok": false, "reason": ...}``.

It only opens a window: nothing is moved, changed or deleted. The path must be absolute,
already normalized, inside the folder that was scanned (``--root``, which the app takes from
its own last scan) and still exist. How it opens:

* Linux: the freedesktop ``org.freedesktop.FileManager1.ShowItems`` call through ``gdbus``
  (Dolphin, Nautilus, Nemo and others open the folder with the item selected); if no file
  manager answers it, ``xdg-open`` on the folder (inside a Flatpak this goes through the portal).
* macOS: ``open -R`` (Finder, item selected).
* Windows: ``explorer /select,`` (item selected).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from urllib.parse import quote

MAX_PATH_LENGTH = 4096
IS_MAC = sys.platform == 'darwin'
IS_WINDOWS = os.name == 'nt'
DBUS_TIMEOUT_S = 5


class RevealError(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _under(path: str, top: str) -> bool:
    if path == top:
        return True
    prefix = top if top.endswith(os.sep) else top + os.sep
    return path.startswith(prefix)


def check_target(path, root) -> str:
    """The path to show, or RevealError(invalid_path | no_scan | outside_scan | missing)."""
    if not isinstance(path, str) or not path or len(path) > MAX_PATH_LENGTH or '\0' in path:
        raise RevealError('invalid_path')
    if not isinstance(root, str) or not root or '\0' in root:
        raise RevealError('no_scan')
    if not os.path.isabs(path) or os.path.normpath(path) != path:
        raise RevealError('invalid_path')
    root = os.path.normpath(root)
    if not _under(path, root):
        raise RevealError('outside_scan')
    if not os.path.lexists(path):
        raise RevealError('missing')
    return path


def _spawn(argv) -> bool:
    """Starts argv detached (its own session, no stdin/stdout); False if it cannot start."""
    try:
        subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, close_fds=True,
                         **({} if IS_WINDOWS else {'start_new_session': True}))
    except (OSError, ValueError):
        return False
    return True


def _show_items(path, which=shutil.which, run=subprocess.run) -> bool:
    gdbus = which('gdbus')
    if not gdbus:
        return False
    uri = 'file://' + quote(path, safe='/')  # quote() also encodes ' so the GVariant stays valid
    argv = [gdbus, 'call', '--session', '--dest', 'org.freedesktop.FileManager1',
            '--object-path', '/org/freedesktop/FileManager1',
            '--method', 'org.freedesktop.FileManager1.ShowItems', f"['{uri}']", '']
    try:
        proc = run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=DBUS_TIMEOUT_S)
    except (OSError, subprocess.SubprocessError, ValueError):
        return False
    return proc.returncode == 0


def reveal(path: str, which=shutil.which, run=subprocess.run, spawn=_spawn) -> dict:
    if IS_WINDOWS:
        ok = spawn(['explorer.exe', '/select,', path])
        return {'ok': True, 'method': 'explorer'} if ok else {'ok': False, 'reason': 'no_opener'}
    if IS_MAC:
        ok = spawn(['/usr/bin/open', '-R', path])
        return {'ok': True, 'method': 'finder'} if ok else {'ok': False, 'reason': 'no_opener'}
    if _show_items(path, which, run):
        return {'ok': True, 'method': 'filemanager1'}
    opener = which('xdg-open')
    if not opener:
        return {'ok': False, 'reason': 'no_opener'}
    folder = path if os.path.isdir(path) and not os.path.islink(path) else os.path.dirname(path)
    if spawn([opener, folder]):
        return {'ok': True, 'method': 'xdg-open'}
    return {'ok': False, 'reason': 'no_opener'}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='python -m rog_monitor.disk_reveal',
                                     description='Show one item of the scanned folder in the file manager.')
    parser.add_argument('--root', required=True, help='folder the disk space view scanned')
    parser.add_argument('--path', required=True, help='file or folder to show')
    args = parser.parse_args(argv)
    try:
        out = reveal(check_target(args.path, args.root))
    except RevealError as exc:
        out = {'ok': False, 'reason': exc.reason}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + '\n')
    return 0  # the answer is the JSON line; the apps read it only on exit code 0


if __name__ == '__main__':
    sys.exit(main())
