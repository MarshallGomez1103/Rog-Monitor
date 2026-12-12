"""Disk space scanner (WizTree-like view), read-only and on demand.

Walks one folder with ``os.scandir`` iteratively (explicit stack, no recursion limit and only
one directory handle open at a time), sums *allocated* sizes from ``lstat`` (``st_blocks * 512``
where the platform reports blocks), never follows symlinks, stays on the starting filesystem
(``st_dev``) and skips the virtual trees /proc, /sys, /dev and /run. Permission errors are
counted, not raised. A time budget, an entry budget and a cancel callback stop the walk early;
the partial tree is still returned (``partial: true`` + ``stop_reason``).

The result keeps the top N children per folder (the rest is grouped as one ``other`` node),
the 50 largest files and a per-extension summary. It never deletes or writes anything.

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
DEFAULT_TOP_N = 20
DEFAULT_MAX_DEPTH = 12
DEFAULT_MAX_NODES = 8000
DEFAULT_MAX_SECONDS = 120.0
DEFAULT_MAX_ENTRIES = 5_000_000
TOP_FILES = 50
TOP_EXTENSIONS = 30
MAX_SAMPLES = 20
CHECK_EVERY = 256  # entradas entre comprobaciones de reloj / cancelación
PROGRESS_INTERVAL_S = 0.25


class ScanError(Exception):
    """The root cannot be scanned (missing, not a directory, virtual filesystem…)."""

    def __init__(self, reason: str, message: str = ''):
        super().__init__(message or reason)
        self.reason = reason


def _entry_stat(entry: os.DirEntry) -> os.stat_result:
    # Punto único (los tests lo sustituyen para simular otro st_dev).
    return entry.stat(follow_symlinks=False)


def _root_stat(path: str) -> os.stat_result:
    return os.lstat(path)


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


def is_virtual(path: str, virtual_roots=VIRTUAL_ROOTS) -> bool:
    return any(path == v or path.startswith(v + '/') for v in virtual_roots)


class _Frame:
    __slots__ = ('path', 'name', 'depth', 'pending', 'own', 'files', 'dirs', 'heap',
                 'other_size', 'other_count', 'children', 'total_files', 'total_dirs', 'seq')

    def __init__(self, path: str, name: str, depth: int, own: int):
        self.path = path
        self.name = name
        self.depth = depth
        self.pending: list[tuple[str, int]] | None = None  # subcarpetas por visitar (None = aún sin leer)
        self.own = own  # tamaño del propio directorio (sus bloques)
        self.files = 0  # bytes de archivos directos
        self.dirs = 0  # bytes de subcarpetas terminadas
        self.heap: list[tuple[int, int, str]] = []  # top-N archivos directos (min-heap)
        self.other_size = 0  # archivos directos que no entraron en el top-N
        self.other_count = 0
        self.children: list[dict] = []  # subcarpetas terminadas (ya recortadas)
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
                 virtual_roots=VIRTUAL_ROOTS, clock: Callable[[], float] = time.monotonic):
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
        # contadores
        self.entries = 0
        self.bytes = 0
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
                return  # enlace duro ya contado (como du)
            self._seen_inodes.add(key)
        size = allocated_size(st)
        self.files += 1
        self.bytes += size
        frame.files += size
        frame.total_files += 1
        seq = self._next_seq()
        if len(frame.heap) < self.top_n:
            heapq.heappush(frame.heap, (size, seq, name))
        elif size > frame.heap[0][0]:
            out = heapq.heapreplace(frame.heap, (size, seq, name))
            frame.other_size += out[0]
            frame.other_count += 1
        else:
            frame.other_size += size
            frame.other_count += 1
        if len(self._top_files) < TOP_FILES:
            heapq.heappush(self._top_files, (size, seq, os.path.join(path_dir, name)))
        elif size > self._top_files[0][0]:
            heapq.heapreplace(self._top_files, (size, seq, os.path.join(path_dir, name)))
        ext = extension_of(name)
        slot = self._ext.get(ext)
        if slot is None:
            self._ext[ext] = [size, 1]
        else:
            slot[0] += size
            slot[1] += 1

    def _read_dir(self, frame: _Frame) -> None:
        """List a directory once: files are accounted now, subfolders queued."""
        pending: list[tuple[str, int]] = []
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
                    if st.st_dev != self.root_dev:
                        self.skipped_mount_count += 1
                        if len(self.skipped_mounts) < MAX_SAMPLES:
                            self.skipped_mounts.append(entry.path)
                        continue
                    if is_virtual(entry.path, self.virtual_roots):
                        if len(self.skipped_virtual) < MAX_SAMPLES:
                            self.skipped_virtual.append(entry.path)
                        continue
                    # nombre + tamaño propio de la subcarpeta (así no se repite el lstat)
                    pending.append((entry.name, allocated_size(st)))
                else:
                    self._add_file(frame, entry.name, frame.path, st)

    def _finish(self, frame: _Frame) -> dict:
        """Turn a finished frame into a node: top-N children + one 'other' node."""
        files_nodes = [{'name': name, 'size': size, 'kind': 'file'}
                       for size, _seq, name in frame.heap]
        total = frame.own + frame.files + frame.dirs
        node = {'name': frame.name, 'size': total, 'kind': 'dir',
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
        other_count = frame.other_count + sum(1 if n['kind'] == 'file' else n['files'] + n['dirs'] + 1
                                              for n in rest)
        if other_size > 0 or other_count > 0:
            keep.append({'name': '', 'size': other_size, 'kind': 'other', 'count': other_count})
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
        self.root = root
        self.root_dev = st.st_dev
        self._started = self.clock()
        self._last_progress = self._started
        self.dirs = 1
        self.entries = 0
        root_frame = _Frame(root, root, 0, allocated_size(st))
        self.bytes += root_frame.own
        stack = [root_frame]
        tree: dict | None = None
        while stack:
            frame = stack[-1]
            if frame.pending is None and not self._stop:
                self._current = frame.path
                self._read_dir(frame)
            if frame.pending and not self._stop and not self._check_budget():
                name, own = frame.pending.pop()
                child = _Frame(os.path.join(frame.path, name), name, frame.depth + 1, own)
                self.dirs += 1
                self.bytes += child.own
                stack.append(child)
                continue
            # carpeta terminada (o parada): cerrar y subir el nodo al padre
            stack.pop()
            node = self._finish(frame)
            if stack:
                parent = stack[-1]
                parent.dirs += node['size']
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
            'total_bytes': tree['size'], 'entries': self.entries, 'files': self.files,
            'dirs': self.dirs, 'elapsed_s': round(elapsed, 3),
            'partial': self._stop is not None, 'stop_reason': self._stop,
            'errors': dict(self.errors), 'error_samples': self.error_samples,
            'skipped': {'mounts': self.skipped_mounts, 'mount_count': self.skipped_mount_count,
                        'virtual': self.skipped_virtual},
            'hardlinks_skipped': self.hardlinks_skipped,
            'top_n': self.top_n,
            'tree': tree,
            'top_files': [{'path': p, 'size': s} for s, _seq, p in top],
            'extensions': ext_rows,
            'extensions_other': {'bytes': sum(v[0] for _k, v in rest), 'count': sum(v[1] for _k, v in rest),
                                 'kinds': len(rest)},
        }


def prune_tree(tree: dict, max_nodes: int) -> int:
    """Keep at most ``max_nodes`` nodes, expanding the biggest folders first.

    A folder keeps all of its (already top-N) children or none of them (``collapsed: true``),
    so every level the UI shows is consistent. Returns the number of nodes kept.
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
            if kid.get('kind') == 'dir' and kid.get('children'):
                seq += 1
                heapq.heappush(heap, (-kid['size'], seq, kid))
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

    if args.nice > 0:
        try:
            os.nice(args.nice)  # cede CPU al resto (el stream de telemetría incluido)
        except OSError:
            pass
    cancelled = {'flag': False}
    parent = os.getppid()

    def on_signal(_signum, _frame):
        cancelled['flag'] = True

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    def cancel() -> bool:
        # cancelado por señal, o el proceso padre murió (huérfano: no seguir leyendo el disco)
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
