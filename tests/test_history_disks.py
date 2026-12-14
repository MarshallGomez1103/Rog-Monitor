"""Per-disk temperature history (history_store.disk_minutes): live sensors only, merged per
minute, pruned with the rest, and returned per disk by query()."""
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path

from rog_monitor import history_store as hs

T0 = 1_700_000_040
VALS = (50.0, 40.0, 10.0, 5.0, 30.0, 15.0, None, 2000)


def live(dev, temp, model="Disk X", source="hwmon"):
    return {"dev": dev, "model": model, "temp": temp, "temp_info": {"c": temp, "source": source}}


class DiskTick(unittest.TestCase):
    def test_only_live_sane_temperatures_of_valid_names(self):
        got = hs.disk_tick([
            live("nvme0n1", 41.5, "  Samsung 990  "),
            live("sda", 35, source="drivetemp"),
            live("sdb", 30, source="smart_cache"),      # hours old: not history
            live("sdc", None),
            live("sdd", float("nan")),
            live("sde", 400),
            live("../x", 40),
            live("a" * 40, 40),
            "junk", None,
            {"dev": "sdf", "temp": True, "temp_info": {"source": "hwmon"}},
        ])
        self.assertEqual(got, {"nvme0n1": ("Samsung 990", 41.5), "sda": ("Disk X", 35.0)})
        self.assertEqual(hs.disk_tick(None), {})

    def test_at_most_max_disks(self):
        many = [live(f"sd{chr(97 + i)}", 30) for i in range(hs.MAX_DISKS + 5)]
        self.assertEqual(len(hs.disk_tick(many)), hs.MAX_DISKS)


class Store(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="roghistd-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.path = self.tmp / "rog-monitor" / hs.DB_NAME

    def store(self):
        s = hs.HistoryStore(self.path, warn=lambda m: None)
        self.addCleanup(s.close)
        return s

    def disk_rows(self):
        db = sqlite3.connect(self.path)
        try:
            return db.execute("SELECT ts, disk, model, n, temp_avg, temp_max FROM disk_minutes "
                              "ORDER BY ts, disk").fetchall()
        finally:
            db.close()

    def test_one_row_per_disk_and_minute(self):
        s = self.store()
        for i in range(60):
            s.add(VALS, now=T0 + i, disks={"nvme0n1": ("NVMe A", 40.0 + i % 4),
                                           **({"sda": ("SATA B", 30.0)} if i < 10 else {})})
        s.add(VALS, now=T0 + 60, disks={})
        self.assertEqual(self.disk_rows(), [(T0, "nvme0n1", "NVMe A", 60, 41.5, 43.0),
                                            (T0, "sda", "SATA B", 10, 30.0, 30.0)])

    def test_a_minute_written_twice_is_merged(self):
        s = self.store()
        s.add(VALS, now=T0, disks={"sda": ("B", 30.0)})
        s.flush()
        s.close()
        s2 = self.store()
        s2.add(VALS, now=T0 + 5, disks={"sda": ("B", 40.0)})
        s2.close()
        self.assertEqual(self.disk_rows(), [(T0, "sda", "B", 2, 35.0, 40.0)])

    def test_query_returns_each_disk_on_the_same_buckets(self):
        s = self.store()
        for m in range(3):
            for i in range(60):
                s.add(VALS, now=T0 + 60 * m + i, disks={"nvme0n1": ("NVMe A", 40.0 + m)})
        s.close()
        q = hs.query("24h", self.path, now=T0 + 200)
        self.assertTrue(q["ok"])
        (d,) = q["disks"]
        self.assertEqual(d["disk"], "nvme0n1")
        self.assertEqual(d["model"], "NVMe A")
        self.assertEqual(len(d["avg"]), len(q["t"]))
        self.assertEqual(d["stats"], {"min": 40.0, "avg": 41.0, "max": 42.0})
        main = q["series"]["cpu_temp_avg"]  # the disk series sits on the same buckets as the rest
        self.assertEqual([v is None for v in d["avg"]], [v is None for v in main])
        self.assertEqual(max(v for v in d["max"] if v is not None), 42.0)

    def test_old_database_without_the_table_still_reads(self):
        s = self.store()
        s.add(VALS, now=T0)
        s.close()
        db = sqlite3.connect(self.path)
        db.execute("DROP TABLE disk_minutes")
        db.commit()
        db.close()
        q = hs.query("24h", self.path, now=T0 + 120)
        self.assertTrue(q["ok"])
        self.assertEqual(q["disks"], [])
        db = sqlite3.connect(self.path)
        try:
            self.assertGreaterEqual(hs.prune(db, T0 + 120, 30), 0)
        finally:
            db.close()

    def test_prune_drops_old_disk_rows(self):
        s = self.store()
        s.add(VALS, now=T0, disks={"sda": ("B", 30.0)})
        s.add(VALS, now=T0 + 60, disks={"sda": ("B", 31.0)})
        s.close()
        db = sqlite3.connect(self.path)
        try:
            hs.prune(db, T0 + 86400 + 30, 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM disk_minutes").fetchone()[0], 1)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
