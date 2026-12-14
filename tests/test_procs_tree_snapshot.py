"""Árbol completo sin deltas: fixtures, timeout y CLI sin procesos reales."""

import io
import json
import unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest import mock

from rog_monitor import procs

try:
    from test_procs_fixtures import FakeProc
    from test_procs_tree import put
except ImportError:
    from tests.test_procs_fixtures import FakeProc
    from tests.test_procs_tree import put


class TreeSnapshot(unittest.TestCase):
    def test_first_scan_includes_idle_new_and_zombie_without_inventing_cpu(self):
        with FakeProc() as fp, mock.patch("time.time", return_value=1700000000.5):
            put(fp, 10, utime=0, rss=256)
            put(fp, 11, ppid=10, utime=100, rss=512)
            put(fp, 12, ppid=10, state="Z", rss=0)
            result = procs.read_tree()
        self.assertTrue(result["complete"])
        self.assertEqual([r["pid"] for r in result["rows"]], [10, 11, 12])
        self.assertEqual(result["rows"][1]["ppid"], 10)
        self.assertEqual(result["rows"][2]["state"], "Z")
        self.assertEqual({r["ts"] for r in result["rows"]}, {1700000000.5})
        self.assertTrue(all("cpu" not in r and "cpu_core" not in r and "_jiffies" not in r for r in result["rows"]))

    def test_explicit_root_has_no_top_limit_or_jiffies_read(self):
        with FakeProc() as fp:
            for pid in range(10, 50):
                put(fp, pid, rss=256)
            with mock.patch.object(procs, "_total_jiffies", side_effect=AssertionError("no deltas")):
                result = procs.read_tree(fp.root)
        self.assertTrue(result["complete"])
        self.assertEqual(len(result["rows"]), 40)

    def test_empty_tree_is_complete_but_missing_root_is_incomplete(self):
        with FakeProc() as fp:
            self.assertEqual(procs.read_tree(fp.root), {"rows": [], "complete": True})
            self.assertEqual(procs.read_tree(fp.root / "missing"), {"rows": [], "complete": False})

    def test_failed_stat_marks_scan_incomplete_and_retains_valid_rows(self):
        with FakeProc() as fp:
            put(fp, 10, rss=256)
            put(fp, 11, rss=256)
            (fp.root / "11" / "stat").unlink()
            result = procs.read_tree(fp.root)
        self.assertFalse(result["complete"])
        self.assertEqual([r["pid"] for r in result["rows"]], [10])

    def test_reused_pid_during_capture_is_incomplete_not_silently_omitted(self):
        with FakeProc() as fp:
            entry = put(fp, 10, starttime="100", rss=256)
            read_text = Path.read_text

            def changing(path, *args, **kwargs):
                data = read_text(path, *args, **kwargs)
                if path == entry / "status":
                    put(fp, 10, starttime="200", rss=256)
                return data

            with mock.patch.object(Path, "read_text", changing):
                result = procs.read_tree(fp.root)
        self.assertEqual(result, {"rows": [], "complete": False})

    def test_unknown_uid_is_explicit_and_does_not_masquerade_as_fixture_owner(self):
        with FakeProc() as fp:
            put(fp, 10, uids=None, rss=256)
            result = procs.read_tree(fp.root)
        self.assertTrue(result["complete"])
        self.assertIsNone(result["rows"][0]["uid"])

    def test_timeout_preserves_partial_tree_and_declares_incomplete(self):
        with FakeProc() as fp:
            put(fp, 10, rss=256)

            class InterruptedRoot:
                def iterdir(self):
                    yield fp.root / "10"
                    raise procs._Timeout

            with mock.patch.object(procs, "Path", return_value=InterruptedRoot()):
                result = procs.read_tree()
        self.assertFalse(result["complete"])
        self.assertEqual([r["pid"] for r in result["rows"]], [10])

    def test_non_pid_entries_ignored_invalid_pid_fails_closed(self):
        with FakeProc() as fp:
            put(fp, 10, rss=256)
            (fp.root / "self").mkdir()
            (fp.root / "cpuinfo").write_text("fixture")
            self.assertTrue(procs.read_tree(fp.root)["complete"])
            put(fp, 0, rss=256)
            result = procs.read_tree(fp.root)
        self.assertFalse(result["complete"])
        self.assertEqual([r["pid"] for r in result["rows"]], [10])


class TreeCli(unittest.TestCase):
    def test_tree_mode_serializes_complete_and_partial_snapshot_without_app(self):
        for complete in (True, False):
            payload = {"rows": [{"pid": 10, "ppid": 1, "uid": None, "starttime": "100"}], "complete": complete}
            out = io.StringIO()
            with mock.patch.object(procs, "read_tree", return_value=payload) as read, \
                    mock.patch.object(procs, "ProcReader", side_effect=AssertionError("no warmup")), \
                    redirect_stdout(out):
                self.assertEqual(procs.main(["--tree"]), 0)
            read.assert_called_once_with()
            self.assertEqual(json.loads(out.getvalue()), payload)

    def test_unknown_option_exits_before_reading(self):
        with mock.patch.object(procs, "read_tree") as read, redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                procs.main(["--unknown"])
        self.assertEqual(raised.exception.code, 2)
        read.assert_not_called()

    def test_default_selfcheck_is_preserved_with_fake_reader_only(self):
        reader = mock.Mock()
        reader.read.side_effect = [[], [{"pid": 10, "cpu": 2, "mem_mb": 1}]]
        reader.top_memory.return_value = [{"pid": 10, "mem_mb": 1}]
        out = io.StringIO()
        with mock.patch.object(procs, "ProcReader", return_value=reader), \
                mock.patch.object(procs.time, "sleep") as sleep, redirect_stdout(out):
            self.assertEqual(procs.main([]), 0)
        sleep.assert_called_once_with(0.2)
        self.assertIn("OK: 1 procs", out.getvalue())


if __name__ == "__main__":
    unittest.main()
