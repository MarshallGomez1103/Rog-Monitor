"""Disk space scanner (WizTree-like view), read-only and on demand.

Walks one folder with ``os.scandir`` iteratively (explicit stack, no recursion limit and only
one directory handle open at a time), sums *allocated* sizes from ``lstat`` (``st_blocks * 512``
where the platform reports blocks), never follows symlinks, stays on the starting filesystem
(``st_dev``) and skips the virtual trees /proc, /sys, /dev and /run (except /run/media, where
udisks mounts real disks). Scanning a mount folder itself (/run/media/<user>, /media, /mnt)
enters each disk mounted right under it. Permission errors are
counted, not raised. A time budget, an entry budget and a cancel callback stop the walk early;
the partial tree is still returned (``partial: true`` + ``stop_reason``).

The result keeps the top N children per folder. The rest is grouped as one ``other`` node, which
lists them in ``items`` (at least 95 % of the folder; past 300 000 in the whole scan, or fewer with
very long names, the smallest folders lose their list); the 50 largest files and a per-extension summary are kept too. Every
node also carries ``mine``: the bytes that belong to the user running the scan (POSIX: owner uid;
Windows: inside the user's profile), so the UI can tell the user's own files from system files.
It never deletes or writes anything.

Windows: ``DirEntry.stat()`` reports ``st_dev = 0`` there, so folders are ``lstat``-ed to
compare volumes, and reparse points (junctions, mount folders) are never entered.

CLI (the desktop app spawns this as a separate process, so the telemetry loop never waits):

    python -m rog_monitor.disk_usage --root /home/me [--top 20] [--max-seconds 120]

prints NDJSON: ``{"type": "progress", ...}`` lines at most every 0.25 s, then one
``{"type": "result", ...}`` line (or ``{"type": "error", ...}``). SIGTERM/SIGINT cancel the
walk and still print the partial result.
"""

from __future__ import annotations

import argparse
import heapq
import json
import os
import signal
import stat as stat_mod
import sys
import time
from typing import Callable

SCHEMA = 1
VIRTUAL_ROOTS = ('/proc', '/sys', '/dev', '/run')
# Real filesystems that live under a virtual root: udisks mounts secondary and removable disks
# at /run/media/<user>/<label>.
REAL_UNDER_VIRTUAL = ('/run/media',)
# Folders whose only job is to hold mount points. Scanning one of them (or /run/media/<user>,
# /media/<user>) enters the disks mounted right under it instead of skipping them.
MOUNT_CONTAINERS = ('/run/media', '/media', '/mnt')
USER_MOUNT_CONTAINERS = ('/run/media', '/media')  # these hold one folder per user
IS_WINDOWS = os.name == 'nt'
FILE_ATTRIBUTE_REPARSE_POINT = 0x400
DEFAULT_TOP_N = 20
DEFAULT_MAX_DEPTH = 12
DEFAULT_MAX_NODES = 20000
DEFAULT_MAX_SECONDS = 120.0
DEFAULT_MAX_ENTRIES = 5_000_000
TOP_FILES = 50
TOP_EXTENSIONS = 30
OTHER_ITEMS_MAX = 300_000  # entries listed inside all the "other" nodes of one scan
OTHER_ITEMS_BYTES = 27_000_000  # their JSON: the desktop app drops a result line over 32 MB
OTHER_ITEMS_MIN = 200  # a longer list stops once OTHER_EXPLAINED % of its folder has a name
OTHER_EXPLAINED = 95
MAX_SAMPLES = 20
CHECK_EVERY = 256  # entries between clock / cancel checks
PROGRESS_INTERVAL_S = 0.25


class ScanError(Exception):
    """The root cannot be scanned (missing, not a directory, virtual filesystem…)."""

    def __init__(self, reason: str, message: str = ''):
        super().__init__(message or reason)
        self.reason = reason


def _entry_stat(entry: os.DirEntry) -> os.stat_result:
    # Single point (the tests replace it to simulate another st_dev).
    return entry.stat(follow_symlinks=False)


def _root_stat(path: str) -> os.stat_result:
    return os.lstat(path)


def _dir_stat(entry: os.DirEntry) -> os.stat_result:
    """Stat used for a subfolder. On Windows the DirEntry stat has no st_dev, so lstat it."""
    if IS_WINDOWS:
        return os.lstat(entry.path)
    return _entry_stat(entry)


def is_reparse_point(st: os.stat_result) -> bool:
    return bool(getattr(st, 'st_file_attributes', 0) & FILE_ATTRIBUTE_REPARSE_POINT)


def default_owner() -> Callable[[str, os.stat_result], bool]:
    """Returns is_mine(path, st): True when the entry belongs to the user running the scan."""
    getuid = getattr(os, 'getuid', None)
    if getuid is not None:
        uid = getuid()
        return lambda _path, st: getattr(st, 'st_uid', -1) == uid
    home = os.path.normcase(os.path.abspath(os.path.expanduser('~'))).rstrip('\\/')

    def inside_home(path: str, _st) -> bool:
        p = os.path.normcase(path)
        return p == home or p.startswith(home + os.sep)
    return inside_home


def allocated_size(st: os.stat_result) -> int:
    """Bytes really used on disk (sparse files count less); falls back to st_size."""
    blocks = getattr(st, 'st_blocks', None)
    if isinstance(blocks, int) and blocks >= 0:
        return blocks * 512
    return max(0, int(st.st_size))


def extension_of(name: str) -> str:
    """Lower-case extension without the dot; '' for none, dotfiles or odd suffixes."""
    dot = name.rfind('.')
    if dot <= 0 or dot == len(name) - 1:
        return ''
    ext = name[dot + 1:].lower()
    if len(ext) > 10 or not ext.isalnum():
        return ''
    return ext


def _under(path: str, roots) -> bool:
    return any(path == r or path.startswith(r + '/') for r in roots)


def is_virtual(path: str, virtual_roots=VIRTUAL_ROOTS) -> bool:
    if _under(path, REAL_UNDER_VIRTUAL):
        return False
    return _under(path, virtual_roots)


def is_mount_container(path: str) -> bool:
    """/run/media, /media, /mnt and the per-user folders /run/media/<user>, /media/<user>."""
    return path in MOUNT_CONTAINERS or os.path.dirname(path) in USER_MOUNT_CONTAINERS


class _Frame:
    __slots__ = ('path', 'name', 'depth', 'dev', 'pending', 'own', 'own_mine', 'files', 'files_mine',
                 'dirs', 'dirs_mine', 'heap', 'other_size', 'other_mine', 'other_count', 'children',
                 'total_files', 'total_dirs', 'seq')

    def __init__(self, path: str, name: str, depth: int, own: int, own_mine: bool = False,
                 dev: int = 0):
        self.path = path
        self.name = name
        self.depth = depth
        self.dev = dev  # filesystem of this folder: subfolders on another one are mount points
        # subfolders to visit: (name, own size, own size is mine, st_dev) — None = not read yet
        self.pending: list[tuple[str, int, bool, int]] | None = None
        self.own = own  # size of the directory itself (its blocks)
        self.own_mine = own if own_mine else 0
        self.files = 0  # bytes of direct files
        self.files_mine = 0
        self.dirs = 0  # bytes of finished subfolders
        self.dirs_mine = 0
        self.heap: list[tuple[int, int, str, bool]] = []  # top-N direct files (min-heap)
        self.other_size = 0  # direct files that did not make the top-N
        self.other_mine = 0
        self.other_count = 0
        self.children: list[dict] = []  # finished subfolders (already trimmed)
        self.total_files = 0
        self.total_dirs = 0
        self.seq = 0


class DiskScanner:
    """One scan. ``scan()`` returns the result dict; it never raises for entries inside."""

    def __init__(self, root: str, *, top_n: int = DEFAULT_TOP_N, max_depth: int = DEFAULT_MAX_DEPTH,
                 max_nodes: int = DEFAULT_MAX_NODES, max_seconds: float = DEFAULT_MAX_SECONDS,
                 max_entries: int = DEFAULT_MAX_ENTRIES, cancel: Callable[[], bool] | None = None,
                 progress: Callable[[dict], None] | None = None,
                 progress_interval: float = PROGRESS_INTERVAL_S,
                 virtual_roots=VIRTUAL_ROOTS, clock: Callable[[], float] = time.monotonic,
                 owner: Callable[[str, os.stat_result], bool] | None = None,
                 max_listed: int = OTHER_ITEMS_MAX):
        self.root_arg = root
        self.top_n = max(1, int(top_n))
        self.max_depth = max(1, int(max_depth))
        self.max_nodes = max(1, int(max_nodes))
        self.max_seconds = float(max_seconds)
        self.max_entries = max(1, int(max_entries))
        self.cancel = cancel or (lambda: False)
        self.progress = progress
        self.progress_interval = progress_interval
        self.virtual_roots = tuple(virtual_roots)
        self.clock = clock
        self.is_mine = owner or default_owner()
        self.max_listed = max(0, int(max_listed))
        # min-heap (folder size, seq, other node, bytes): the lists of the smallest folders leave first
        self._lists: list[tuple[int, int, dict, int]] = []
        self._listed = 0
        self._listed_bytes = 0
        # counters
        self.entries = 0
        self.bytes = 0
        self.mine_bytes = 0
        self.skipped_links = 0
        self.files = 0
        self.dirs = 0
        self.errors = {'permission': 0, 'other': 0}
        self.error_samples: list[dict] = []
        self.skipped_mounts: list[str] = []
        self.skipped_mount_count = 0
        self.skipped_virtual: list[str] = []
        self.hardlinks_skipped = 0
        self._seen_inodes: set[tuple[int, int]] = set()
        self._top_files: list[tuple[int, int, str]] = []
        self._ext: dict[str, list[int]] = {}
        self._seq = 0
        self._stop: str | None = None
        self._started = 0.0
        self._last_progress = 0.0
        self._current = ''
        self.cross_mounts = False

    # ---------------------------------------------------------------- helpers
    def _error(self, exc: OSError, path: str) -> None:
        kind = 'permission' if isinstance(exc, PermissionError) else 'other'
        self.errors[kind] += 1
        if len(self.error_samples) < MAX_SAMPLES:
            self.error_samples.append({'path': path, 'kind': kind, 'errno': exc.errno})

    def _next_seq(self) -> int:
        self._seq += 1
        return self._seq

    def _check_budget(self) -> bool:
        """True when the walk must stop (budget or cancel); emits progress when due."""
        if self._stop:
            return True
        now = self.clock()
        if self.cancel():
            self._stop = 'cancelled'
        elif now - self._started >= self.max_seconds:
            self._stop = 'time'
        elif self.entries >= self.max_entries:
            self._stop = 'entries'
        if self.progress and now - self._last_progress >= self.progress_interval:
            self._last_progress = now
            self.progress(self._progress_payload(now))
        return self._stop is not None

    def _progress_payload(self, now: float) -> dict:
        return {'type': 'progress', 'entries': self.entries, 'bytes': self.bytes,
                'files': self.files, 'dirs': self.dirs,
                'errors': self.errors['permission'] + self.errors['other'],
                'elapsed_s': round(now - self._started, 2), 'current': self._current}

    def _add_file(self, frame: _Frame, name: str, path_dir: str, st: os.stat_result) -> None:
        if st.st_nlink > 1 and not stat_mod.S_ISDIR(st.st_mode):
            key = (st.st_dev, st.st_ino)
            if key in self._seen_inodes:
                self.hardlinks_skipped += 1
                return  # hard link already counted (like du)
            self._seen_inodes.add(key)
        size = allocated_size(st)
        full = os.path.join(path_dir, name)
        mine = bool(self.is_mine(full, st))
        self.files += 1
        self.bytes += size
        frame.files += size
        frame.total_files += 1
        if mine:
            self.mine_bytes += size
            frame.files_mine += size
        seq = self._next_seq()
        item = (size, seq, name, mine)
        if len(frame.heap) < self.top_n + self.max_listed:
            heapq.heappush(frame.heap, item)
        elif size > frame.heap[0][0]:
            out = heapq.heapreplace(frame.heap, item)
            frame.other_size += out[0]
            frame.other_mine += out[0] if out[3] else 0
            frame.other_count += 1
        else:
            frame.other_size += size
            frame.other_mine += size if mine else 0
            frame.other_count += 1
        if len(self._top_files) < TOP_FILES:
            heapq.heappush(self._top_files, (size, seq, full, mine))
        elif size > self._top_files[0][0]:
            heapq.heapreplace(self._top_files, (size, seq, full, mine))
        ext = extension_of(name)
        slot = self._ext.get(ext)
        if slot is None:
            self._ext[ext] = [size, 1]
        else:
            slot[0] += size
            slot[1] += 1

    def _read_dir(self, frame: _Frame) -> None:
        """List a directory once: files are accounted now, subfolders queued."""
        pending: list[tuple[str, int, bool, int]] = []
        frame.pending = pending
        try:
            it = os.scandir(frame.path)
        except OSError as exc:
            self._error(exc, frame.path)
            return
        with it:
            while True:
                try:
                    entry = next(it)
                except StopIteration:
                    break
                except OSError as exc:
                    self._error(exc, frame.path)
                    break
                self.entries += 1
                if self.entries % CHECK_EVERY == 0 and self._check_budget():
                    break
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                    st = _entry_stat(entry)
                except OSError as exc:
                    self._error(exc, entry.path)
                    continue
                if is_dir and stat_mod.S_ISDIR(st.st_mode):
                    if IS_WINDOWS:
                        try:
                            st = _dir_stat(entry)
                        except OSError as exc:
                            self._error(exc, entry.path)
                            continue
                        if is_reparse_point(st):
                            self.skipped_links += 1  # junction or mounted folder: never entered
                            continue
                    if st.st_dev != frame.dev and not (self.cross_mounts and is_mount_container(frame.path)):
                        self.skipped_mount_count += 1
                        if len(self.skipped_mounts) < MAX_SAMPLES:
                            self.skipped_mounts.append(entry.path)
                        continue
                    if is_virtual(entry.path, self.virtual_roots):
                        if len(self.skipped_virtual) < MAX_SAMPLES:
                            self.skipped_virtual.append(entry.path)
                        continue
                    # name + the subfolder's own size (so the lstat is not repeated)
                    pending.append((entry.name, allocated_size(st), bool(self.is_mine(entry.path, st)),
                                    st.st_dev))
                else:
                    self._add_file(frame, entry.name, frame.path, st)

    def _finish(self, frame: _Frame) -> dict:
        """Turn a finished frame into a node: top-N children + one 'other' node."""
        files_nodes = [{'name': name, 'size': size, 'kind': 'file', 'mine': size if mine else 0}
                       for size, _seq, name, mine in frame.heap]
        total = frame.own + frame.files + frame.dirs
        node = {'name': frame.name, 'size': total, 'kind': 'dir',
                'mine': frame.own_mine + frame.files_mine + frame.dirs_mine,
                'files': frame.total_files, 'dirs': frame.total_dirs}
        if frame.depth >= self.max_depth:
            node['truncated'] = True
            node['children'] = []
            return node
        candidates = frame.children + files_nodes
        candidates.sort(key=lambda n: (-n['size'], n['name']))
        keep = candidates[:self.top_n]
        rest = candidates[self.top_n:]
        other_size = frame.other_size + sum(n['size'] for n in rest)
        other_mine = frame.other_mine + sum(n['mine'] for n in rest)
        other_count = frame.other_count + sum(1 if n['kind'] == 'file' else n['files'] + n['dirs'] + 1
                                              for n in rest)
        if other_size > 0 or other_count > 0:
            other = {'name': '', 'size': other_size, 'kind': 'other', 'count': other_count,
                     'mine': other_mine}
            keep.append(other)
            items: list[dict] = []
            named = total - other_size
            weight = 0
            for n in rest[:self.max_listed]:
                if len(items) >= OTHER_ITEMS_MIN and named * 100 >= total * OTHER_EXPLAINED:
                    break
                if weight + _listed_bytes(n) > OTHER_ITEMS_BYTES * 9 // 10:
                    break  # room for the lists of the folders above it
                named += n['size']
                weight += _listed_bytes(n)
                items.append(n)
            other['items'] = items
            heapq.heappush(self._lists, (total, self._next_seq(), other, weight))
            self._listed += len(items)
            self._listed_bytes += weight
            while self._listed > self.max_listed or self._listed_bytes > OTHER_ITEMS_BYTES:
                _size, _seq, smallest, weight = heapq.heappop(self._lists)
                self._listed -= len(smallest.pop('items'))
                self._listed_bytes -= weight
        node['children'] = keep
        return node

    # ---------------------------------------------------------------- walk
    def scan(self) -> dict:
        try:
            root = os.path.realpath(os.path.abspath(self.root_arg))
            st = _root_stat(root)
        except FileNotFoundError as exc:
            raise ScanError('missing', str(exc)) from exc
        except OSError as exc:
            raise ScanError('unreadable', str(exc)) from exc
        if not stat_mod.S_ISDIR(st.st_mode):
            raise ScanError('not_directory', root)
        if is_virtual(root, self.virtual_roots):
            raise ScanError('virtual_fs', root)
        root_mine = bool(self.is_mine(root, st))
        self.root = root
        self.root_dev = st.st_dev
        self.cross_mounts = is_mount_container(root)
        self._started = self.clock()
        self._last_progress = self._started
        self.dirs = 1
        self.entries = 0
        root_frame = _Frame(root, root, 0, allocated_size(st), root_mine, st.st_dev)
        self.bytes += root_frame.own
        self.mine_bytes += root_frame.own_mine
        stack = [root_frame]
        tree: dict | None = None
        while stack:
            frame = stack[-1]
            if frame.pending is None and not self._stop:
                self._current = frame.path
                self._read_dir(frame)
            if frame.pending and not self._stop and not self._check_budget():
                name, own, own_mine, dev = frame.pending.pop()
                child = _Frame(os.path.join(frame.path, name), name, frame.depth + 1, own, own_mine, dev)
                self.dirs += 1
                self.bytes += child.own
                self.mine_bytes += child.own_mine
                stack.append(child)
                continue
            # folder finished (or stopped): close it and move the node up to the parent
            stack.pop()
            node = self._finish(frame)
            if stack:
                parent = stack[-1]
                parent.dirs += node['size']
                parent.dirs_mine += node['mine']
                parent.total_files += node['files']
                parent.total_dirs += node['dirs'] + 1
                parent.children.append(node)
            else:
                tree = node
        elapsed = self.clock() - self._started
        if self.progress:
            self.progress(self._progress_payload(self.clock()))
        assert tree is not None
        prune_tree(tree, self.max_nodes)
        return self._result(tree, elapsed)

    def _result(self, tree: dict, elapsed: float) -> dict:
        top = sorted(self._top_files, key=lambda x: (-x[0], x[2]))
        exts = sorted(self._ext.items(), key=lambda kv: (-kv[1][0], kv[0]))
        ext_rows = [{'ext': k, 'bytes': v[0], 'count': v[1]} for k, v in exts[:TOP_EXTENSIONS]]
        rest = exts[TOP_EXTENSIONS:]
        return {
            'type': 'result', 'schema': SCHEMA, 'ok': True, 'root': self.root,
            'total_bytes': tree['size'], 'mine_bytes': tree['mine'],
            'entries': self.entries, 'files': self.files,
            'dirs': self.dirs, 'elapsed_s': round(elapsed, 3),
            'partial': self._stop is not None, 'stop_reason': self._stop,
            'errors': dict(self.errors), 'error_samples': self.error_samples,
            'skipped': {'mounts': self.skipped_mounts, 'mount_count': self.skipped_mount_count,
                        'virtual': self.skipped_virtual},
            'hardlinks_skipped': self.hardlinks_skipped, 'links_skipped': self.skipped_links,
            'top_n': self.top_n,
            'tree': tree,
            'top_files': [{'path': p, 'size': s, 'mine': m} for s, _seq, p, m in top],
            'extensions': ext_rows,
            'extensions_other': {'bytes': sum(v[0] for _k, v in rest), 'count': sum(v[1] for _k, v in rest),
                                 'kinds': len(rest)},
        }


def _listed_bytes(node: dict) -> int:
    """About what a listed entry weighs in the JSON result: its name plus its fixed fields."""
    return len(node['name'].encode('utf-8', 'replace')) + (64 if node['kind'] == 'file' else 128)


def prune_tree(tree: dict, max_nodes: int) -> int:
    """Keep at most ``max_nodes`` nodes, expanding the biggest folders first.

    A folder keeps all of its (already top-N) children or none of them (``collapsed: true``),
    so every level the UI shows is consistent. The folders listed inside ``other`` are expanded the
    same way (the list itself is bounded by the scanner). Returns the number of nodes kept.
    """
    count = 1
    heap: list[tuple[int, int, dict]] = [(-tree['size'], 0, tree)]
    seq = 0
    while heap:
        _neg, _s, node = heapq.heappop(heap)
        kids = node.get('children') or []
        if not kids:
            continue
        if count + len(kids) > max_nodes:
            node['children'] = []
            node['collapsed'] = True
            continue
        count += len(kids)
        for kid in kids:
            for sub in kid.get('items', ()) if kid.get('kind') == 'other' else (kid,):
                if sub.get('kind') == 'dir' and sub.get('children'):
                    seq += 1
                    heapq.heappush(heap, (-sub['size'], seq, sub))
    return count


def scan(root: str, **kwargs) -> dict:
    return DiskScanner(root, **kwargs).scan()


# -------------------------------------------------------------------- CLI
def _emit(obj: dict, out=None) -> None:
    out = out or sys.stdout
    out.write(json.dumps(obj, ensure_ascii=False, separators=(',', ':')) + '\n')
    out.flush()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='python -m rog_monitor.disk_usage',
                                     description='Read-only disk space scan (NDJSON on stdout).')
    parser.add_argument('--root', default=os.path.expanduser('~'))
    parser.add_argument('--top', type=int, default=DEFAULT_TOP_N)
    parser.add_argument('--max-depth', type=int, default=DEFAULT_MAX_DEPTH)
    parser.add_argument('--max-nodes', type=int, default=DEFAULT_MAX_NODES)
    parser.add_argument('--max-seconds', type=float, default=DEFAULT_MAX_SECONDS)
    parser.add_argument('--max-entries', type=int, default=DEFAULT_MAX_ENTRIES)
    parser.add_argument('--no-progress', action='store_true')
    parser.add_argument('--nice', type=int, default=10, help='niceness increment (0 = none)')
    args = parser.parse_args(argv)

    if args.nice > 0 and hasattr(os, 'nice'):  # os.nice does not exist on Windows
        try:
            os.nice(args.nice)  # yields CPU to everything else (telemetry stream included)
        except OSError:
            pass
    cancelled = {'flag': False}
    parent = os.getppid()

    def on_signal(_signum, _frame):
        cancelled['flag'] = True

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    def cancel() -> bool:
        # cancelled by a signal, or the parent process died (orphan: stop reading the disk)
        return cancelled['flag'] or os.getppid() != parent

    try:
        result = scan(args.root, top_n=args.top, max_depth=args.max_depth, max_nodes=args.max_nodes,
                      max_seconds=args.max_seconds, max_entries=args.max_entries, cancel=cancel,
                      progress=None if args.no_progress else _emit)
    except ScanError as exc:
        _emit({'type': 'error', 'schema': SCHEMA, 'ok': False, 'reason': exc.reason, 'err': str(exc)})
        return 2
    _emit(result)
    return 0


if __name__ == '__main__':
    sys.exit(main())
