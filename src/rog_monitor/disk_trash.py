"""Move one file or folder from the disk space view to the trash (never a permanent delete).

The desktop app calls this after the user confirms in the disk space view:

    python -m rog_monitor.disk_trash --root /home/me --path /home/me/Videos/old.mkv

and reads one JSON line: ``{"ok": true, "path": ..., "trash": ...}`` or
``{"ok": false, "reason": ...}``.

Rules, checked here and not only in the UI:

* the path must be absolute, already normalized, inside the folder that was scanned
  (``--root``, which the app takes from its own last scan) and not the scanned folder itself;
* no symlink in the folders above it, no mount point, nothing under a trash folder,
  not the home folder and not a top-level system folder;
* on Linux and macOS it must belong to the user running the app (system files and other
  users' files are never moved from here);
* it is moved with ``rename`` into the trash of the same filesystem, following the
  freedesktop.org trash specification on Linux (``~/.local/share/Trash`` or
  ``<mount>/.Trash-<uid>``) and ``~/.Trash`` on macOS, so the file manager can restore it.
  When no trash exists on that filesystem the answer is ``no_trash``: there is no fallback
  to a permanent delete.
"""

from __future__ import annotations

import argparse
import errno
import json
import os
import stat as stat_mod
import sys
import time
from urllib.parse import quote

MAX_PATH_LENGTH = 4096
IS_MAC = sys.platform == 'darwin'
IS_WINDOWS = os.name == 'nt'

# Exact paths that are never moved, whatever their owner.
PROTECTED = frozenset({
    '/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/libx32', '/media',
    '/mnt', '/opt', '/proc', '/root', '/run', '/sbin', '/snap', '/srv', '/sys', '/tmp', '/usr',
    '/var', '/Applications', '/Library', '/System', '/Users', '/Volumes', '/private', '/cores',
})
# Folders whose whole content is never moved (package managers and the OS own them).
PROTECTED_TREES = ('/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc',
                   '/run', '/sbin', '/sys', '/usr', '/var/lib', '/System', '/Library')
# Real disks inside a protected tree: udisks mounts them at /run/media/<user>/<label>. The
# folders that hold them (and each mount point) stay protected; the files on the disk do not.
OPEN_TREES = ('/run/media',)


class TrashError(Exception):
    def __init__(self, reason: str, message: str = ''):
        super().__init__(message or reason)
        self.reason = reason


def _under(path: str, top: str) -> bool:
    top = top.rstrip('/') or '/'
    return path == top or path.startswith(top + '/') if top != '/' else True


def _protected_tree(path: str) -> bool:
    for top in OPEN_TREES:
        if _under(path, top):
            # /run/media and /run/media/<user> are never moved; deeper paths follow the other rules
            return path.count('/') <= top.count('/') + 1
    return any(_under(path, t) for t in PROTECTED_TREES)


def _home() -> str:
    return os.path.realpath(os.path.expanduser('~'))


def _data_home() -> str:
    xdg = os.environ.get('XDG_DATA_HOME', '')
    if xdg and os.path.isabs(xdg):
        return xdg
    return os.path.join(_home(), '.local', 'share')


def _is_trash_path(path: str) -> bool:
    parts = path.split('/')
    return any(p == '.Trash' or p.startswith('.Trash-') or p == '.Trashes' for p in parts) \
        or _under(path, os.path.join(_data_home(), 'Trash'))


def validate(path: object, root: object) -> tuple[str, os.stat_result]:
    """Returns (path, lstat) or raises TrashError with a short reason code."""
    if not isinstance(path, str) or not isinstance(root, str) or not path or not root:
        raise TrashError('invalid_path')
    if len(path) > MAX_PATH_LENGTH or '\0' in path or '\0' in root:
        raise TrashError('invalid_path')
    if IS_WINDOWS:
        raise TrashError('unsupported')
    if not os.path.isabs(path) or not os.path.isabs(root):
        raise TrashError('not_absolute')
    if os.path.normpath(path) != path or path.endswith('/'):
        raise TrashError('invalid_path')
    root_real = os.path.realpath(root)
    if path == root_real or not _under(path, root_real):
        raise TrashError('outside_root')
    parent = os.path.dirname(path)
    if os.path.realpath(parent) != parent:
        raise TrashError('symlink_parent')  # a link above it could point anywhere
    if path in PROTECTED or path == _home() or _protected_tree(path):
        raise TrashError('protected')
    if _is_trash_path(path):
        raise TrashError('in_trash')
    try:
        st = os.lstat(path)
    except FileNotFoundError as exc:
        raise TrashError('missing', str(exc)) from exc
    except OSError as exc:
        raise TrashError('unreadable', str(exc)) from exc
    getuid = getattr(os, 'getuid', None)
    if getuid is not None and st.st_uid != getuid():
        raise TrashError('not_mine')
    if stat_mod.S_ISDIR(st.st_mode) and os.path.ismount(path):
        raise TrashError('mount_point')
    return path, st


def _mount_point(path: str) -> str:
    p = path
    while not os.path.ismount(p):
        up = os.path.dirname(p)
        if up == p:
            break
        p = up
    return p


def _device_of_nearest(path: str) -> int | None:
    p = path
    while True:
        try:
            return os.stat(p).st_dev
        except OSError:
            up = os.path.dirname(p)
            if up == p:
                return None
            p = up


def _ensure_dir(path: str) -> None:
    os.makedirs(path, mode=0o700, exist_ok=True)
    st = os.lstat(path)
    if not stat_mod.S_ISDIR(st.st_mode) or st.st_uid != os.getuid():
        raise TrashError('no_trash')


def pick_trash(path: str, st: os.stat_result) -> tuple[str, str | None]:
    """(trash folder, topdir for relative Path= or None for an absolute one)."""
    if IS_MAC:
        trash = os.path.join(_home(), '.Trash')
        if _device_of_nearest(trash) != st.st_dev:
            raise TrashError('no_trash')
        return trash, None
    home_trash = os.path.join(_data_home(), 'Trash')
    if _device_of_nearest(home_trash) == st.st_dev:
        return home_trash, None
    top = _mount_point(path)
    return os.path.join(top, f'.Trash-{os.getuid()}'), top


def _reserve(files_dir: str, info_dir: str | None, name: str) -> tuple[str, str | None, int | None]:
    """Picks a free name; on Linux the .trashinfo is created first (O_EXCL) to own the name."""
    base, ext = os.path.splitext(name)
    for n in range(1, 10_000):
        candidate = name if n == 1 else (f'{base}.{n}{ext}' if info_dir else f'{base} {n}{ext}')
        dest = os.path.join(files_dir, candidate)
        if os.path.lexists(dest):
            continue
        if info_dir is None:
            return dest, None, None
        info = os.path.join(info_dir, candidate + '.trashinfo')
        try:
            fd = os.open(info, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            continue
        return dest, info, fd
    raise TrashError('trash_failed')


def move_to_trash(path: str, root: str) -> dict:
    path, st = validate(path, root)
    trash, topdir = pick_trash(path, st)
    try:
        if IS_MAC:
            _ensure_dir(trash)
            files_dir, info_dir = trash, None
        else:
            files_dir, info_dir = os.path.join(trash, 'files'), os.path.join(trash, 'info')
            _ensure_dir(trash)
            _ensure_dir(files_dir)
            _ensure_dir(info_dir)
    except OSError as exc:
        raise TrashError('no_trash', str(exc)) from exc
    dest, info, fd = _reserve(files_dir, info_dir, os.path.basename(path))
    if fd is not None:
        shown = os.path.relpath(path, topdir) if topdir else path
        body = '[Trash Info]\nPath={}\nDeletionDate={}\n'.format(
            quote(shown, safe='/'), time.strftime('%Y-%m-%dT%H:%M:%S'))
        with os.fdopen(fd, 'w', encoding='utf-8') as fh:
            fh.write(body)
    try:
        os.rename(path, dest)
    except OSError as exc:
        if info:
            try:
                os.unlink(info)
            except OSError:
                pass
        reason = 'no_trash' if exc.errno == errno.EXDEV else 'trash_failed'
        raise TrashError(reason, str(exc)) from exc
    return {'ok': True, 'path': path, 'trash': trash, 'is_dir': stat_mod.S_ISDIR(st.st_mode)}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='python -m rog_monitor.disk_trash',
                                     description='Move one item from the scanned folder to the trash.')
    parser.add_argument('--root', required=True, help='folder the disk space view scanned')
    parser.add_argument('--path', required=True, help='file or folder to move to the trash')
    args = parser.parse_args(argv)
    try:
        out = move_to_trash(args.path, args.root)
    except TrashError as exc:
        out = {'ok': False, 'reason': exc.reason}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + '\n')
    return 0  # the answer is the JSON line; the apps read it only on exit code 0


if __name__ == '__main__':
    sys.exit(main())
