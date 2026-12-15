"""Hardening and 30-day query latency tests for rog_monitor.history_store."""

from __future__ import annotations

import math
import os
import sqlite3
import stat
import tempfile
import threading
import time
import unittest
from pathlib import Path

from rog_monitor import history_store as hs

T0 = 1_700_000_040  # multiple of 60


def _sample_values(cpu=52.0, gpu=45.0, usage=20.0, gutil=15.0,
                   ram=40.0, cw=18.0, gw=35.0, rpm=2200):
    return (cpu, gpu, usage, gutil, ram, cw, gw, rpm)


def _seed_30d_db(path: Path, start_ts: int) -> None:
    """Create a valid schema DB and bulk-insert 30 days (43,200 minutes) of rows."""
    store = hs.HistoryStore(path)
    try:
        if not store._ensure_writer():
            raise RuntimeError("failed to open history writer for seed")
        total_minutes = 30 * 1440
        cols = ["ts", "n", *hs._COLUMNS]
        insert_min = (
            f"INSERT INTO minutes ({', '.join(cols)}) "
            f"VALUES ({', '.join('?' * len(cols))})"
        )
        insert_disk = (
            "INSERT INTO disk_minutes (ts, disk, model, n, temp_avg, temp_max) "
            "VALUES (?, ?, ?, ?, ?, ?)"
        )
        min_rows = []
        disk_rows = []
        for idx in range(total_minutes):
            ts = start_ts + idx * 60
            base = 40.0 + (idx % 30)
            min_rows.append((
                ts, 60,
                base, base + 2.0,
                base - 5.0, base - 3.0,
                15.0 + (idx % 50), 25.0 + (idx % 50),
                10.0 + (idx % 40), 20.0 + (idx % 40),
                45.0 + (idx % 20), 46.0 + (idx % 20),
                18.0 + (idx % 10), 22.0 + (idx % 10),
                30.0 + (idx % 15), 35.0 + (idx % 15),
                2000 + (idx % 500), 2200 + (idx % 500),
            ))
            disk_rows.append((ts, "nvme0n1", "NVMe Test", 60, 38.0 + (idx % 12), 40.0 + (idx % 12)))
        with store._db:
            store._db.executemany(insert_min, min_rows)
            store._db.executemany(insert_disk, disk_rows)
    finally:
        store.close()


def _benchmark_30d_query(path: Path, now: int, warmup: int = 2, runs: int = 25) -> dict:
    """Run warmup + timed 30d queries and return latency stats (ms) and last result."""
    for _ in range(warmup):
        hs.query("30d", path, now=now)
    latencies_ms = []
    last_res = None
    for _ in range(runs):
        t0 = time.perf_counter()
        last_res = hs.query("30d", path, now=now)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
    ordered = sorted(latencies_ms)
    p50_idx = math.ceil(0.50 * len(ordered)) - 1
    p95_idx = math.ceil(0.95 * len(ordered)) - 1
    return {
        "p50_ms": ordered[p50_idx],
        "p95_ms": ordered[p95_idx],
        "max_ms": ordered[-1],
        "latencies_ms": ordered,
        "res": last_res,
    }


class HardeningBase(unittest.TestCase):
    def setUp(self):
        self._tmp_ctx = tempfile.TemporaryDirectory(prefix="roghist-hard-")
        self.addCleanup(self._tmp_ctx.cleanup)
        self.tmp = Path(self._tmp_ctx.name)
        self.dir = self.tmp / "data" / "rog-monitor"
        self.path = self.dir / hs.DB_NAME
        self.warnings = []

    def make_store(self, **kwargs):
        store = hs.HistoryStore(self.path, warn=self.warnings.append, **kwargs)
        self.addCleanup(store.close)
        return store


class TestSchemaAndIdempotentOpen(HardeningBase):
    def test_schema_tables_wal_permissions_and_reopen_preserves_data(self):
        s1 = self.make_store()
        s1.add(_sample_values(cpu=50.0), now=T0, disks={"nvme0n1": ("SSD 990", 42.0)})
        s1.add(_sample_values(cpu=60.0), now=T0 + 60, disks={"nvme0n1": ("SSD 990", 44.0)})
        s1.close()

        self.assertEqual(stat.S_IMODE(self.dir.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

        db = sqlite3.connect(self.path)
        try:
            tables = {
                r[0] for r in db.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            self.assertEqual(tables, {"minutes", "disk_minutes"})
            self.assertEqual(db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], hs.SCHEMA_VERSION)
        finally:
            db.close()

        s2 = self.make_store()
        s2.add(_sample_values(cpu=70.0), now=T0 + 60, disks={"nvme0n1": ("SSD 990", 46.0)})
        s2.add(_sample_values(cpu=80.0), now=T0 + 120, disks={"nvme0n1": ("SSD 990", 48.0)})
        s2.close()

        db = sqlite3.connect(self.path)
        try:
            min_rows = db.execute("SELECT ts, n, cpu_temp_avg FROM minutes ORDER BY ts").fetchall()
            disk_rows = db.execute(
                "SELECT ts, disk, n, temp_avg FROM disk_minutes ORDER BY ts"
            ).fetchall()
            self.assertEqual(len(min_rows), 3)
            self.assertEqual([r[0] for r in min_rows], [T0, T0 + 60, T0 + 120])
            self.assertEqual(min_rows[1], (T0 + 60, 2, 65.0))
            self.assertEqual(len(disk_rows), 3)
            self.assertEqual(disk_rows[1], (T0 + 60, "nvme0n1", 2, 45.0))
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], hs.SCHEMA_VERSION)
        finally:
            db.close()

    def test_legacy_v0_schema_upgrades_idempotently(self):
        self.dir.mkdir(mode=0o700, parents=True)
        db = sqlite3.connect(self.path)
        try:
            db.execute(hs._CREATE)
            db.execute(
                "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 2, 48.0, 50.0)",
                (T0,),
            )
            db.execute("PRAGMA user_version = 0")
            db.commit()
        finally:
            db.close()

        store = self.make_store()
        store.add(_sample_values(cpu=55.0), now=T0 + 60, disks={"nvme0n1": ("ModelX", 41.0)})
        store.close()

        db = sqlite3.connect(self.path)
        try:
            tables = {
                r[0] for r in db.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            self.assertIn("disk_minutes", tables)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], hs.SCHEMA_VERSION)
            tss = [r[0] for r in db.execute("SELECT ts FROM minutes ORDER BY ts")]
            self.assertEqual(tss, [T0, T0 + 60])
            disks = db.execute("SELECT ts, disk, model FROM disk_minutes").fetchall()
            self.assertEqual(disks, [(T0 + 60, "nvme0n1", "ModelX")])
        finally:
            db.close()

    def test_forward_user_version_disables_without_corrupting_db(self):
        self.dir.mkdir(mode=0o700, parents=True)
        future_ver = hs.SCHEMA_VERSION + 5
        db = sqlite3.connect(self.path)
        try:
            db.execute(hs._CREATE)
            db.execute(
                "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 1, 51.0, 51.0)",
                (T0,),
            )
            db.execute(f"PRAGMA user_version = {future_ver}")
            db.commit()
        finally:
            db.close()

        store = self.make_store()
        store.add(_sample_values(cpu=62.0), now=T0 + 60)
        store.add(_sample_values(cpu=64.0), now=T0 + 120)
        self.assertTrue(store.disabled)
        self.assertFalse(store.writer)
        self.assertEqual(len(self.warnings), 1)
        self.assertEqual(list(self.dir.glob("*.corrupt-*")), [])

        db = sqlite3.connect(self.path)
        try:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], future_ver)
            rows = db.execute("SELECT ts, cpu_temp_avg FROM minutes ORDER BY ts").fetchall()
            self.assertEqual(rows, [(T0, 51.0)])
        finally:
            db.close()


class TestWriterLockAndConcurrency(HardeningBase):
    def test_two_writers_lock_contention_and_handover_merge(self):
        writer_a = self.make_store()
        writer_b = self.make_store()

        writer_a.add(_sample_values(cpu=30.0), now=T0, disks={"nvme0n1": ("WD", 40.0)})
        writer_a.add(_sample_values(cpu=30.0), now=T0 + 1, disks={"nvme0n1": ("WD", 40.0)})
        self.assertTrue(writer_a.flush(now=T0))
        self.assertTrue(writer_a.writer)

        writer_b.add(_sample_values(cpu=90.0), now=T0, disks={"nvme0n1": ("WD", 50.0)})
        self.assertFalse(writer_b.flush(now=T0))
        self.assertFalse(writer_b.writer)
        self.assertFalse(writer_b.disabled)

        writer_b.add(_sample_values(cpu=95.0), now=T0 + 60)
        self.assertFalse(writer_b.flush(now=T0 + 60))

        writer_a.close()

        writer_b.add(_sample_values(cpu=90.0), now=T0, disks={"nvme0n1": ("WD", 50.0)})
        writer_b.add(_sample_values(cpu=90.0), now=T0 + 2, disks={"nvme0n1": ("WD", 50.0)})
        writer_b.add(_sample_values(cpu=72.0), now=T0 + 60, disks={"nvme0n1": ("WD", 42.0)})
        self.assertTrue(writer_b.writer)
        self.assertTrue(writer_b.flush(now=T0 + 60))

        db = sqlite3.connect(self.path)
        try:
            min_rows = db.execute(
                "SELECT ts, n, cpu_temp_avg, cpu_temp_max FROM minutes ORDER BY ts"
            ).fetchall()
            self.assertEqual(len(min_rows), 2)
            self.assertEqual(min_rows[0], (T0, 4, 60.0, 90.0))
            self.assertEqual(min_rows[1], (T0 + 60, 1, 72.0, 72.0))
            disk_row = db.execute(
                "SELECT n, temp_avg, temp_max FROM disk_minutes WHERE ts = ?", (T0,)
            ).fetchone()
            self.assertEqual(disk_row, (4, 45.0, 50.0))
        finally:
            db.close()

    def test_concurrent_reader_queries_during_active_wal_writes(self):
        writer = self.make_store()
        writer.add(_sample_values(cpu=45.0), now=T0, disks={"nvme0n1": ("NVMe", 40.0)})
        self.assertTrue(writer.flush(now=T0))

        stop_event = threading.Event()
        errors = []
        observed_rows = []

        def reader_loop():
            try:
                while not stop_event.is_set() or len(observed_rows) < 10:
                    res = hs.query("24h", self.path, now=T0 + 5000)
                    if not res.get("ok"):
                        errors.append(res)
                        break
                    observed_rows.append(res["rows"])
                    if stop_event.is_set() and len(observed_rows) >= 10:
                        break
                    time.sleep(0.002)
            except Exception as exc:  # pragma: no cover - surfaced via assertion
                errors.append(exc)

        reader = threading.Thread(target=reader_loop, daemon=True)
        reader.start()
        try:
            for m in range(1, 61):
                ts = T0 + m * 60
                writer.add(_sample_values(cpu=45.0 + (m % 20)), now=ts,
                           disks={"nvme0n1": ("NVMe", 40.0 + (m % 5))})
            self.assertTrue(writer.flush(now=T0 + 60 * 60))
        finally:
            stop_event.set()
            reader.join(timeout=5.0)

        self.assertFalse(reader.is_alive())
        self.assertEqual(errors, [])
        self.assertGreaterEqual(len(observed_rows), 10)
        self.assertEqual(observed_rows, sorted(observed_rows))
        self.assertEqual(observed_rows[-1], 61)


class TestCrashAndWalRecovery(HardeningBase):
    def test_uncommitted_transaction_and_torn_wal_preserve_committed_rows(self):
        s1 = self.make_store()
        s1.add(_sample_values(cpu=41.0), now=T0)
        s1.add(_sample_values(cpu=42.0), now=T0 + 60)
        s1.close()

        raw = sqlite3.connect(self.path, isolation_level=None)
        try:
            raw.execute("PRAGMA journal_mode = WAL")
            raw.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            with raw:
                raw.execute(
                    "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 1, 43.0, 43.0)",
                    (T0 + 120,),
                )
            raw.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            raw.execute("BEGIN IMMEDIATE")
            raw.execute(
                "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 1, 999.0, 999.0)",
                (T0 + 180,),
            )
            raw.execute("ROLLBACK")
        finally:
            raw.close()

        wal_path = self.path.with_name(self.path.name + "-wal")
        wal_path.write_bytes(b"\x37\x7f\x06\x82" + b"\x00" * 96)

        s2 = self.make_store()
        s2.add(_sample_values(cpu=44.0), now=T0 + 240)
        s2.close()

        self.assertEqual(list(self.dir.glob("*.corrupt-*")), [])
        db = sqlite3.connect(self.path)
        try:
            rows = db.execute("SELECT ts, cpu_temp_avg FROM minutes ORDER BY ts").fetchall()
            self.assertEqual(
                rows,
                [(T0, 41.0), (T0 + 60, 42.0), (T0 + 120, 43.0), (T0 + 240, 44.0)],
            )
        finally:
            db.close()

    def test_corrupt_header_triggers_recovery_and_continues_writing(self):
        s1 = self.make_store()
        s1.add(_sample_values(cpu=50.0), now=T0)
        s1.add(_sample_values(cpu=51.0), now=T0 + 60)
        s1.close()

        raw_bytes = bytearray(self.path.read_bytes())
        raw_bytes[:100] = b"CORRUPT!" * 12 + b"XXXX"
        self.path.write_bytes(bytes(raw_bytes))
        self.path.with_name(self.path.name + "-wal").write_bytes(b"stale-wal")
        self.path.with_name(self.path.name + "-shm").write_bytes(b"stale-shm")

        s2 = self.make_store()
        s2.add(_sample_values(cpu=63.0), now=T0 + 120)
        self.assertTrue(s2.flush(now=T0 + 120))
        s2.close()

        corrupt_files = list(self.dir.glob(hs.DB_NAME + ".corrupt-*"))
        self.assertEqual(len(corrupt_files), 1)
        self.assertEqual(len(self.warnings), 1)
        self.assertIn("corrupt", self.warnings[0])
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

        res = hs.query("24h", self.path, now=T0 + 180)
        self.assertTrue(res["ok"])
        self.assertEqual(res["rows"], 1)


class TestRetentionPruning(HardeningBase):
    def test_prune_removes_expired_rows_from_both_tables_and_keeps_recent(self):
        store = self.make_store(retention_days=7)
        self.assertTrue(store._ensure_writer())

        now = T0 + 20 * 86400
        cutoff = int(now) - 7 * 86400
        expired = [cutoff - 86400 * d - 60 for d in range(1, 11)]
        kept = [cutoff] + [cutoff + 3600 * h for h in range(1, 10)]

        with store._db:
            for ts in expired + kept:
                store._db.execute(
                    "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 1, 50.0, 50.0)",
                    (ts,),
                )
                store._db.execute(
                    "INSERT INTO disk_minutes (ts, disk, model, n, temp_avg, temp_max) "
                    "VALUES (?, 'nvme0n1', 'Test', 1, 40.0, 40.0)",
                    (ts,),
                )

        removed = hs.prune(store._db, now, 7)
        self.assertEqual(removed, 20)

        min_tss = [r[0] for r in store._db.execute("SELECT ts FROM minutes ORDER BY ts")]
        disk_tss = [r[0] for r in store._db.execute("SELECT ts FROM disk_minutes ORDER BY ts")]
        self.assertEqual(min_tss, sorted(kept))
        self.assertEqual(disk_tss, sorted(kept))
        self.assertEqual(store._db.execute("PRAGMA journal_mode").fetchone()[0], "wal")

    def test_partial_null_weighted_average_fallback_in_24h_and_30d(self):
        store = self.make_store()
        self.assertTrue(store._ensure_writer())

        step = hs.bucket_seconds(hs.RANGES["30d"])
        start_ts = (T0 // step) * step
        mid_ts = start_ts + 150 * step
        b24 = ((mid_ts + 299) // 300) * 300
        now = start_ts + 30 * 86400 - 60

        with store._db:
            store._db.executemany(
                "INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, ?, ?, ?)",
                [
                    (start_ts, 10, 40.0, 40.0),
                    (start_ts + 60, 50, None, None),
                    (b24, 20, 70.0, 70.0),
                    (b24 + 60, 40, None, None),
                ],
            )
        store.close()

        res_30d = hs.query("30d", self.path, now=now)
        self.assertTrue(res_30d["ok"])
        self.assertEqual(res_30d["rows"], 4)
        self.assertEqual(res_30d["series"]["cpu_temp_avg"][0], 40.0)
        self.assertEqual(res_30d["series"]["cpu_temp_avg"][150], 70.0)
        self.assertEqual(res_30d["stats"]["cpu_temp"], {"min": 40.0, "avg": 60.0, "max": 70.0})

        res_24h = hs.query("24h", self.path, now=b24 + 120)
        self.assertTrue(res_24h["ok"])
        self.assertEqual(res_24h["rows"], 2)
        non_null_24h = [v for v in res_24h["series"]["cpu_temp_avg"] if v is not None]
        self.assertEqual(non_null_24h, [70.0])
        self.assertEqual(res_24h["stats"]["cpu_temp"], {"min": 70.0, "avg": 70.0, "max": 70.0})


class TestThirtyDayQueryBenchmark(HardeningBase):
    def test_30d_query_p95_under_50ms(self):
        step = hs.bucket_seconds(hs.RANGES["30d"])
        start_ts = (T0 // step) * step
        now = start_ts + 30 * 86400 - 60
        _seed_30d_db(self.path, start_ts)

        db = sqlite3.connect(self.path)
        try:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM minutes").fetchone()[0], 43_200)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM disk_minutes").fetchone()[0], 43_200)
        finally:
            db.close()

        stats = _benchmark_30d_query(self.path, now, warmup=2, runs=25)
        res = stats["res"]
        self.assertTrue(res["ok"])
        self.assertEqual(res["rows"], 43_200)
        self.assertGreater(len(res["t"]), 0)
        self.assertLessEqual(len(res["t"]), hs.MAX_POINTS)
        self.assertTrue(any(v is not None for v in res["series"]["cpu_temp_avg"]))
        self.assertEqual(len(res["disks"]), 1)
        self.assertTrue(any(v is not None for v in res["disks"][0]["avg"]))
        budget_ms = float(os.environ.get("ROG_SQLITE_P95_BUDGET_MS", "150" if os.environ.get("CI") else "50"))
        self.assertLess(
            stats["p95_ms"],
            budget_ms,
            f"30d query p95={stats['p95_ms']:.2f}ms (p50={stats['p50_ms']:.2f}ms, max={stats['max_ms']:.2f}ms, budget={budget_ms:.1f}ms)",
        )


if __name__ == "__main__":
    unittest.main()
