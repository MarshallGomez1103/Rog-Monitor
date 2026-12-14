"""Identidad y parentesco de procesos con /proc simulado; sin señales reales."""

import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import procs

try:
    from test_procs_fixtures import FakeProc
except ImportError:
    from tests.test_procs_fixtures import FakeProc


def put(fp, pid, ppid=1, starttime="12345", uids=(1000, 1000, 1000, 1000), **kwargs):
    entry = fp.put(pid, **kwargs)
    text = (entry / "stat").read_text()
    end = text.rfind(")")
    fields = text[end + 2:].split()
    fields[1], fields[19] = str(ppid), str(starttime)
    (entry / "stat").write_text(text[:end + 2] + " ".join(fields))
    if uids is not None:
        (entry / "status").write_text("Name:\tfixture\nUid:\t" + "\t".join(map(str, uids)) + "\n")
    return entry


class ProcessTree(unittest.TestCase):
    def test_additive_identity_preserves_cpu_units_and_exact_rss(self):
        with FakeProc(ncpu=4) as fp, mock.patch("time.time", return_value=1700000000.5):
            put(fp, 10, ppid=8, starttime="987654321012345678", comm="a (b))", utime=100, rss=257)
            reader = procs.ProcReader()
            reader.read()
            put(fp, 10, ppid=8, starttime="987654321012345678", comm="a (b))", utime=110, rss=257)
            fp.total += 100
            row = reader.read(top=25)[0]
            memory = reader.top_memory()[0]
        self.assertEqual((row["cpu"], row["cpu_core"], row["mem_mb"]), (10.0, 40.0, 1))
        for snapshot in (row, memory):
            self.assertEqual(snapshot["name"], "a (b))")
            self.assertEqual(snapshot["ppid"], 8)
            self.assertEqual(snapshot["uid"], 1000)
            self.assertEqual(snapshot["starttime"], "987654321012345678")
            self.assertEqual(snapshot["state"], "S")
            self.assertEqual(snapshot["rss_bytes"], 257 * 4096)
            self.assertEqual(snapshot["ts"], 1700000000.5)

    def test_pid_reuse_with_more_jiffies_needs_a_new_baseline(self):
        with FakeProc() as fp:
            put(fp, 10, starttime="100", utime=100, rss=512)
            reader = procs.ProcReader()
            reader.read()
            put(fp, 10, starttime="200", utime=500, rss=512)
            fp.total += 100
            self.assertEqual(reader.read(include_idle=True), [])
            put(fp, 10, starttime="200", utime=510, rss=512)
            fp.total += 100
            self.assertEqual(reader.read()[0]["cpu"], 10.0)

    def test_missing_leader_orphan_zombie_and_other_uid_remain_truthful(self):
        with FakeProc() as fp:
            put(fp, 10, rss=512)
            put(fp, 11, ppid=10, rss=256)
            put(fp, 12, ppid=10, uids=(1001, 1001, 1001, 1001), rss=256)
            put(fp, 13, state="Z", rss=0)
            reader = procs.ProcReader()
            reader.read(include_idle=True)
            (fp.root / "10" / "stat").unlink()
            fp.total += 100
            rows = {r["pid"]: r for r in reader.read(include_idle=True)}
            memory = reader.top_memory()
        self.assertEqual(set(rows), {11, 12, 13})
        self.assertEqual((rows[11]["ppid"], rows[12]["uid"]), (10, 1001))
        self.assertEqual((rows[13]["state"], rows[13]["cpu"], rows[13]["rss_bytes"]), ("Z", 0.0, 0))
        self.assertEqual({r["pid"] for r in memory}, {11, 12})

    def test_uid_unavailable_or_malformed_is_unknown_not_fixture_owner(self):
        with FakeProc() as fp:
            for pid, uids in ((10, None), (11, (1000, 1000)), (12, (1000, "x", 1000, 1000)),
                              (13, (-1, 1000, 1000, 1000))):
                put(fp, pid, uids=uids, rss=256)
            rows = procs.ProcReader().top_memory()
        self.assertEqual(len(rows), 4)
        self.assertTrue(all(r["uid"] is None for r in rows))

    def test_recycled_pid_during_status_read_is_discarded(self):
        with FakeProc() as fp:
            entry = put(fp, 10, starttime="100", rss=256)
            read_text = Path.read_text

            def changing(path, *args, **kwargs):
                data = read_text(path, *args, **kwargs)
                if path == entry / "status":
                    put(fp, 10, starttime="200", rss=256)
                return data

            reader = procs.ProcReader()
            with mock.patch.object(Path, "read_text", changing):
                self.assertEqual(reader.top_memory(), [])

    def test_disappeared_pid_during_status_read_is_discarded(self):
        with FakeProc() as fp:
            entry = put(fp, 10, rss=256)
            read_text = Path.read_text

            def disappearing(path, *args, **kwargs):
                data = read_text(path, *args, **kwargs)
                if path == entry / "status":
                    (entry / "stat").unlink()
                return data

            with mock.patch.object(Path, "read_text", disappearing):
                self.assertEqual(procs.ProcReader().top_memory(), [])

    def test_malformed_identity_never_creates_parent_or_reuses_delta(self):
        with FakeProc() as fp:
            put(fp, 10, ppid=-1, rss=256)
            put(fp, 11, starttime="not-number", rss=256)
            entry = put(fp, 12, rss=256)
            (entry / "stat").write_text((entry / "stat").read_text().replace("12 (", "99 (", 1))
            self.assertEqual(procs.ProcReader().top_memory(), [])

    def test_top25_and_scan_timestamp_remain_consistent(self):
        with FakeProc() as fp, mock.patch("time.time", return_value=1700000000.5):
            for pid in range(10, 40):
                put(fp, pid, rss=256)
            reader = procs.ProcReader()
            reader.read(top=25)
            for pid in range(10, 40):
                put(fp, pid, utime=pid, rss=256)
            fp.total += 100
            rows = reader.read(top=25)
        self.assertEqual(len(rows), 25)
        self.assertEqual([r["pid"] for r in rows], list(range(39, 14, -1)))
        self.assertEqual({r["ts"] for r in rows}, {1700000000.5})


if __name__ == "__main__":
    unittest.main()
