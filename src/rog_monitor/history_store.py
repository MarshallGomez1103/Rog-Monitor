"""Persistent long-term history (SQLite, stdlib only).

The sampling loop (App.sample, shared by the TUI and the desktop JSON-stream
backend) calls :meth:`HistoryStore.add` once per tick. That only updates a few
in-memory accumulators; ONE row per minute (avg + max of each metric) is written
when the minute changes, in a single transaction. Nothing touches the disk per tick.

Design notes:

* Database: ``$XDG_DATA_HOME/rog-monitor/history.sqlite`` (``config.DATA_DIR``),
  WAL mode, directory 0700, file 0600.
* Single writer: the TUI and the desktop backend can run at the same time. A lock
  file (``history.lock``, ``fcntl.flock``; ``msvcrt`` on Windows) decides who writes.
  The other process keeps sampling but does not write; it retries the lock once per
  minute, so it takes over when the writer exits.
* Crash-safe: every write is one transaction. A minute row that already exists
  (restart or writer hand-over inside the same minute) is merged, never duplicated.
* Corrupt database: moved aside to ``history.sqlite.corrupt-<date>`` (only the newest
  copy is kept) and recreated.
* Read-only / locked file system: history is silently disabled with ONE warning.
* Bounded: retention (``history.retention_days``, default 30, max 365) plus a hard row
  cap, pruned at most once per hour, with incremental vacuum and a WAL size limit.

Read side: :func:`query` (24 h / 7 d / 30 d, downsampled to <= ~300 buckets),
:func:`export_csv` and :func:`summary` (TUI). CLI for the desktop app::

    python -m rog_monitor.history_store query --range 24h
    python -m rog_monitor.history_store export --range 7d --out FILE.csv
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import logging
import math
import os
import sqlite3
import sys
import time
from pathlib import Path

from .config import DATA_DIR

try:  # Linux / macOS
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None
try:  # pragma: no cover - Windows only
    import msvcrt
except ImportError:
    msvcrt = None

log = logging.getLogger(__name__)
log.addHandler(logging.NullHandler())  # never print on the TUI screen

DB_NAME = "history.sqlite"
LOCK_NAME = "history.lock"
SCHEMA_VERSION = 1

# Stored metrics (columns <m>_avg and <m>_max). Units: °C, %, W, rpm.
METRICS = ("cpu_temp", "gpu_temp", "cpu_usage", "gpu_util", "ram_used",
           "cpu_power", "gpu_power", "fan_rpm")
UNITS = {"cpu_temp": "°C", "gpu_temp": "°C", "cpu_usage": "%", "gpu_util": "%",
         "ram_used": "%", "cpu_power": "W", "gpu_power": "W", "fan_rpm": "rpm"}

RANGES = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}
MAX_POINTS = 300
DEFAULT_RETENTION_DAYS = 30
RETENTION_BOUNDS = (1, 365)
MAX_ROWS = RETENTION_BOUNDS[1] * 1440 + 1440  # hard cap even if the clock jumps
PRUNE_EVERY_S = 3600
WAL_LIMIT_BYTES = 4 * 1024 * 1024


def default_path() -> Path:
    return DATA_DIR / DB_NAME


def clamp_retention(days) -> int:
    try:
        value = int(days)
    except (TypeError, ValueError, OverflowError):
        return DEFAULT_RETENTION_DAYS
    return max(RETENTION_BOUNDS[0], min(RETENTION_BOUNDS[1], value))


def tick_values(cpu: dict, gpu_active: dict, sysd: dict, fans, watts) -> tuple:
    """Values of one tick in METRICS order (None = no data). Cheap: no I/O."""
    rpm = None
    if fans:
        for fan in fans:
            r = fan.get("rpm") if isinstance(fan, dict) else None
            if isinstance(r, (int, float)) and (rpm is None or r > rpm):
                rpm = r
    return (cpu.get("avg"), gpu_active.get("temp"), cpu.get("usage"), gpu_active.get("util"),
            sysd.get("ram_percent"), watts, gpu_active.get("power"), rpm)


_COLUMNS = [f"{m}_{k}" for m in METRICS for k in ("avg", "max")]
_CREATE = ("CREATE TABLE IF NOT EXISTS minutes (ts INTEGER PRIMARY KEY, n INTEGER NOT NULL, "
           + ", ".join(f"{c} REAL" for c in _COLUMNS) + ")")


def _merge_sql() -> str:
    """UPSERT that merges a minute already written (restart or writer handover)."""
    sets = ["n = minutes.n + excluded.n"]
    for m in METRICS:
        a, x = f"{m}_avg", f"{m}_max"
        sets.append(f"{a} = CASE WHEN excluded.{a} IS NULL THEN minutes.{a} "
                    f"WHEN minutes.{a} IS NULL THEN excluded.{a} "
                    f"ELSE (minutes.{a} * minutes.n + excluded.{a} * excluded.n) "
                    f"/ (minutes.n + excluded.n) END")
        sets.append(f"{x} = CASE WHEN excluded.{x} IS NULL THEN minutes.{x} "
                    f"WHEN minutes.{x} IS NULL OR excluded.{x} > minutes.{x} THEN excluded.{x} "
                    f"ELSE minutes.{x} END")
    cols = ["ts", "n", *_COLUMNS]
    return (f"INSERT INTO minutes ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) "
            f"ON CONFLICT(ts) DO UPDATE SET {', '.join(sets)}")


_UPSERT = _merge_sql()


def _is_corrupt(exc: BaseException) -> bool:
    # OperationalError (locked, read-only, can't open) inherits from DatabaseError: it is not corruption.
    return isinstance(exc, sqlite3.DatabaseError) and not isinstance(exc, sqlite3.OperationalError)


class HistoryStore:
    """Writer side. One instance per process; call add() every tick, close() at exit."""

    def __init__(self, path: Path | None = None, retention_days: int = DEFAULT_RETENTION_DAYS,
                 warn=None):
        self.path = Path(path) if path else default_path()
        self.lock_path = self.path.with_name(LOCK_NAME)
        self.retention_days = clamp_retention(retention_days)
        self._warn_cb = warn
        self._warned = False
        self.disabled = False          # read-only FS / no permissions: not retried
        self.writer = False            # holds the writer lock
        self._lock_fd = None
        self._db = None
        self._last_prune = None
        self._minute = None
        self._reset()

    # ---------------------------------------------------------------- per tick (hot path)

    def _reset(self) -> None:
        n = len(METRICS)
        self._n = 0
        self._sum = [0.0] * n
        self._cnt = [0] * n
        self._max = [None] * n

    def add(self, values, now: float | None = None) -> None:
        """Accumulates one tick (values in METRICS order). Writes only when the minute changes."""
        if self.disabled:
            return
        now = time.time() if now is None else now
        minute = int(now // 60) * 60
        if minute != self._minute:
            if self._minute is not None and self._n:
                self.flush(now)
            self._minute = minute
            self._reset()
        self._n += 1
        s, c, mx = self._sum, self._cnt, self._max
        for i, v in enumerate(values):
            if v is None or v != v:  # None / NaN
                continue
            s[i] += v
            c[i] += 1
            if mx[i] is None or v > mx[i]:
                mx[i] = v

    # ---------------------------------------------------------------- once per minute

    def flush(self, now: float | None = None) -> bool:
        """Writes the accumulated minute (one row, one transaction). True if it was written."""
        if self.disabled or self._minute is None or not self._n:
            return False
        if now is None:  # close(): the clock of the accumulated minute, not another one
            now = self._minute + 60
        row = [self._minute, self._n]
        for i in range(len(METRICS)):
            row.append(round(self._sum[i] / self._cnt[i], 2) if self._cnt[i] else None)
            row.append(round(self._max[i], 2) if self._max[i] is not None else None)
        self._reset()
        if not self._ensure_writer():
            return False
        for attempt in (1, 2):
            try:
                with self._db:  # transaction: commit or rollback, never half-done
                    self._db.execute(_UPSERT, row)
                break
            except sqlite3.Error as exc:
                if attempt == 1 and _is_corrupt(exc):
                    self._recover()
                    if self._db is not None:
                        continue
                self._warn(f"history: write failed ({exc}); history paused")
                return False
        self._maybe_prune(now)
        return True

    def close(self) -> None:
        """Writes the current minute (merged if another process continues) and releases the lock."""
        try:
            if self._n:
                self.flush()
        finally:
            if self._db is not None:
                try:
                    self._db.close()
                except sqlite3.Error:
                    pass
                self._db = None
            self._release_lock()

    # ---------------------------------------------------------------- internals

    def _warn(self, message: str) -> None:
        if self._warned:
            return
        self._warned = True
        log.warning(message)
        if self._warn_cb:
            try:
                self._warn_cb(message)
            except Exception:  # the notice never breaks the tick
                pass

    def _disable(self, message: str) -> None:
        self.disabled = True
        self._release_lock()
        self._warn(message)

    def _prepare_dir(self) -> None:
        d = self.path.parent
        d.mkdir(mode=0o700, parents=True, exist_ok=True)
        st = d.stat()
        if hasattr(os, "getuid") and st.st_uid == os.getuid() and st.st_mode & 0o077:
            os.chmod(d, 0o700)

    def _try_lock(self) -> bool:
        if self._lock_fd is not None:
            return True
        fd = os.open(self.lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            elif msvcrt is not None:  # pragma: no cover - Windows
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError:  # another process writes: this one only reads
            os.close(fd)
            return False
        self._lock_fd = fd
        return True

    def _release_lock(self) -> None:
        fd, self._lock_fd = self._lock_fd, None
        self.writer = False
        if fd is not None:
            try:
                os.close(fd)  # closing the fd releases flock / msvcrt
            except OSError:
                pass

    def _ensure_writer(self) -> bool:
        if self._db is not None:
            return True
        try:
            self._prepare_dir()
            if not self._try_lock():
                return False
        except OSError as exc:
            self._disable(f"history: cannot use {self.path.parent} ({exc}); history disabled")
            return False
        self.writer = True
        try:
            self._open()
        except sqlite3.Error as exc:
            if _is_corrupt(exc):
                self._recover()
                if self._db is not None:
                    return True
            self._disable(f"history: cannot open {self.path} ({exc}); history disabled")
            return False
        except OSError as exc:
            self._disable(f"history: cannot open {self.path} ({exc}); history disabled")
            return False
        return True

    def _open(self) -> None:
        fresh = not self.path.exists()
        if fresh:  # create with 0600 before sqlite opens it
            os.close(os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600))
        else:
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
        db = sqlite3.connect(self.path, timeout=2.0, isolation_level=None)
        try:
            ok = db.execute("PRAGMA quick_check").fetchone()
            if not ok or ok[0] != "ok":
                raise sqlite3.DatabaseError(f"quick_check: {ok[0] if ok else '?'}")
            db.execute("PRAGMA auto_vacuum = INCREMENTAL")  # only effective on a new DB
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("PRAGMA synchronous = NORMAL")
            db.execute(f"PRAGMA journal_size_limit = {WAL_LIMIT_BYTES}")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise sqlite3.OperationalError(f"schema {version} is newer than {SCHEMA_VERSION}")
            with db:
                db.execute(_CREATE)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        except BaseException:
            db.close()
            raise
        db.isolation_level = ""  # implicit transactions for `with db:`
        self._db = db

    def _recover(self) -> None:
        """Moves the corrupt DB (and its -wal/-shm) aside and creates a new one."""
        if self._db is not None:
            try:
                self._db.close()
            except sqlite3.Error:
                pass
            self._db = None
        stamp = time.strftime("%Y%m%d-%H%M%S")
        for old in self.path.parent.glob(self.path.name + ".corrupt-*"):
            try:
                old.unlink()  # only the most recent copy is kept
            except OSError:
                pass
        try:
            self.path.replace(self.path.with_name(f"{self.path.name}.corrupt-{stamp}"))
            for suffix in ("-wal", "-shm"):
                side = self.path.with_name(self.path.name + suffix)
                if side.exists():
                    side.unlink()
            self._open()
        except (OSError, sqlite3.Error) as exc:
            self._disable(f"history: corrupt database could not be replaced ({exc})")
            return
        self._warn(f"history: corrupt database moved aside ({self.path.name}.corrupt-{stamp})")

    def _maybe_prune(self, now: float) -> None:
        if self._last_prune is not None and now - self._last_prune < PRUNE_EVERY_S:
            return
        self._last_prune = now
        try:
            prune(self._db, now, self.retention_days)
        except sqlite3.Error as exc:
            self._warn(f"history: prune failed ({exc})")


def prune(db: sqlite3.Connection, now: float, retention_days: int) -> int:
    """Deletes what is older than the retention and what exceeds MAX_ROWS. Returns deleted rows."""
    cutoff = int(now) - clamp_retention(retention_days) * 86400
    with db:
        removed = db.execute("DELETE FROM minutes WHERE ts < ?", (cutoff,)).rowcount
        removed += db.execute(
            "DELETE FROM minutes WHERE ts <= (SELECT ts FROM minutes ORDER BY ts DESC "
            "LIMIT 1 OFFSET ?)", (MAX_ROWS,)).rowcount
    if removed:
        db.execute("PRAGMA incremental_vacuum")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    return removed


# ==================================================================== read side


def _connect_ro(path: Path) -> sqlite3.Connection | None:
    """Read connection that never creates the file. None if there is no DB (or it cannot be read)."""
    if not path.exists():
        return None
    # mode=ro fails on a closed WAL DB (no -shm); rw opens without creating the file and never
    # writes here; immutable=1 covers a read-only directory.
    for uri in (f"file:{path}?mode=ro", f"file:{path}?mode=rw", f"file:{path}?immutable=1"):
        db = None
        try:
            db = sqlite3.connect(uri, uri=True, timeout=2.0)
            db.execute("SELECT 1 FROM minutes LIMIT 1")
            return db
        except sqlite3.Error:
            if db is not None:
                db.close()
    return None


def bucket_seconds(range_s: int, max_points: int = MAX_POINTS) -> int:
    """Bucket width (a multiple of 60 s) so the range fits in <= max_points."""
    return max(60, math.ceil(range_s / max_points / 60) * 60)


def query(range_key: str = "24h", path: Path | None = None, now: float | None = None,
          max_points: int = MAX_POINTS) -> dict:
    """Downsampled, dense series (gaps = None) for 24h / 7d / 30d.

    Returns {ok, range, bucket_s, start, t: [...], series: {<m>_avg: [...], <m>_max: [...]},
    stats: {<m>: {min, avg, max}}, rows, units}."""
    if range_key not in RANGES:
        return {"ok": False, "err": f"unknown range {range_key!r}"}
    path = Path(path) if path else default_path()
    now = time.time() if now is None else now
    span = RANGES[range_key]
    step = bucket_seconds(span, max_points)
    end = int(now // step) * step
    start = end - step * (math.ceil(span / step) - 1)
    t = list(range(start, end + 1, step))
    series = {c: [None] * len(t) for c in _COLUMNS}
    stats = {m: {"min": None, "avg": None, "max": None} for m in METRICS}
    out = {"ok": True, "range": range_key, "bucket_s": step, "start": start, "t": t,
           "series": series, "stats": stats, "rows": 0, "units": UNITS,
           "metrics": list(METRICS)}
    db = _connect_ro(path)
    if db is None:
        return out
    avg_sel = ", ".join(
        f"SUM({m}_avg * n) / NULLIF(SUM(CASE WHEN {m}_avg IS NOT NULL THEN n END), 0), "
        f"MAX({m}_max)" for m in METRICS)
    try:
        rows = db.execute(
            f"SELECT (ts / ?) * ?, COUNT(*), {avg_sel} FROM minutes WHERE ts >= ? AND ts < ? "
            f"GROUP BY 1 ORDER BY 1", (step, step, start, end + step)).fetchall()
        st = db.execute(
            "SELECT " + ", ".join(
                f"MIN({m}_avg), SUM({m}_avg * n) / NULLIF(SUM(CASE WHEN {m}_avg IS NOT NULL "
                f"THEN n END), 0), MAX({m}_max)" for m in METRICS)
            + " FROM minutes WHERE ts >= ? AND ts < ?", (start, end + step)).fetchone()
    except sqlite3.Error as exc:
        return {**out, "ok": False, "err": str(exc)}
    finally:
        db.close()
    for row in rows:
        i = (row[0] - start) // step
        if not 0 <= i < len(t):
            continue
        out["rows"] += row[1]
        for j, col in enumerate(_COLUMNS):
            v = row[2 + j]
            series[col][i] = None if v is None else round(v, 1)
    for k, m in enumerate(METRICS):
        lo, avg, hi = st[3 * k:3 * k + 3]
        stats[m] = {"min": None if lo is None else round(lo, 1),
                    "avg": None if avg is None else round(avg, 1),
                    "max": None if hi is None else round(hi, 1)}
    return out


def export_csv(range_key: str, out, path: Path | None = None, now: float | None = None) -> int:
    """Writes the per-minute rows of the range as CSV (local ISO time). Returns rows."""
    if range_key not in RANGES:
        raise ValueError(f"unknown range {range_key!r}")
    path = Path(path) if path else default_path()
    now = time.time() if now is None else now
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["time", "epoch", "samples",
                     *[f"{c}_{UNITS[c.rsplit('_', 1)[0]]}".replace("°C", "C")
                       .replace("%", "pct") for c in _COLUMNS]])
    db = _connect_ro(path)
    if db is None:
        return 0
    count = 0
    try:
        cur = db.execute(f"SELECT ts, n, {', '.join(_COLUMNS)} FROM minutes WHERE ts >= ? "
                         f"ORDER BY ts", (int(now) - RANGES[range_key],))
        for row in cur:
            writer.writerow([time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(row[0])),
                             row[0], row[1], *["" if v is None else v for v in row[2:]]])
            count += 1
    finally:
        db.close()
    return count


def summary(path: Path | None = None, now: float | None = None, points: int = 96) -> dict:
    """Last 24 h for the TUI: stats per metric and a short series (avg) for a sparkline."""
    data = query("24h", path, now, max_points=points)
    if not data.get("ok"):
        return {"ok": False, "rows": 0, "metrics": {}}
    metrics = {m: {**data["stats"][m], "spark": data["series"][f"{m}_avg"], "unit": UNITS[m]}
               for m in METRICS}
    return {"ok": True, "rows": data["rows"], "metrics": metrics, "bucket_s": data["bucket_s"]}


# ==================================================================== CLI (desktop app)


def _settings() -> dict:
    from .config import Config

    hist = Config().get("history")
    hist = hist if isinstance(hist, dict) else {}
    return {"enabled": bool(hist.get("enabled", True)),
            "retention_days": clamp_retention(hist.get("retention_days", DEFAULT_RETENTION_DAYS))}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rog_monitor.history_store")
    sub = parser.add_subparsers(dest="cmd", required=True)
    q = sub.add_parser("query")
    q.add_argument("--range", choices=sorted(RANGES), default="24h")
    e = sub.add_parser("export")
    e.add_argument("--range", choices=sorted(RANGES), default="24h")
    e.add_argument("--out", required=True, help="CSV path ('-' = stdout)")
    args = parser.parse_args(argv)

    if args.cmd == "query":
        res = query(args.range)
        res.update(_settings(), path=str(default_path()))
        print(json.dumps(res, separators=(",", ":"), allow_nan=False))
        return 0
    if args.out == "-":
        export_csv(args.range, sys.stdout)
        return 0
    buf = io.StringIO()
    n = export_csv(args.range, buf)
    try:
        with open(args.out, "w", encoding="utf-8", newline="") as fh:
            fh.write(buf.getvalue())
    except OSError as exc:
        print(json.dumps({"ok": False, "err": str(exc)}))
        return 0
    print(json.dumps({"ok": True, "path": args.out, "rows": n}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
