"""The collector .pyz builds anywhere and gives the same bytes (docs/fleet/spec.md).

Regression: `monitor --fleet` crashed with "ZIP does not support timestamps
before 1980" west of Greenwich (1980-01-01 00:00 UTC is still 1979 there) and
with files whose time is 1970, as on ostree systems.
"""

import os
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from rog_monitor import fleet_collector


def _with_tz(tz):
    old = os.environ.get("TZ")
    os.environ["TZ"] = tz
    time.tzset()
    return old


def _restore_tz(old):
    if old is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = old
    time.tzset()


class CollectorBuild(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="rog-collector-test-"))
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))

    def _build(self, name, tz="UTC"):
        old = _with_tz(tz)
        try:
            return fleet_collector.build(self.tmp / name)
        finally:
            _restore_tz(old)

    def test_builds_west_of_greenwich(self):
        path, sha = self._build("bogota.pyz", "America/Bogota")
        self.assertTrue(path.is_file())
        self.assertEqual(len(sha), 64)

    def test_builds_when_a_file_has_time_zero(self):
        real_stage = fleet_collector._stage

        def stage_with_1970_file(stage):
            real_stage(stage)
            old = stage / "rog_monitor" / "old-file.txt"
            old.write_text("from 1970\n", encoding="utf-8")
            os.utime(old, (0, 0))
            os.utime(stage / "rog_monitor" / "cli.py", (0, 0))

        with mock.patch.object(fleet_collector, "_stage", stage_with_1970_file):
            path, _ = self._build("epoch.pyz", "America/Bogota")
        with zipfile.ZipFile(path) as z:
            self.assertIn("rog_monitor/old-file.txt", z.namelist())
            self.assertEqual({i.date_time for i in z.infolist()}, {(1980, 1, 1, 0, 0, 0)})

    def test_same_bytes_in_any_time_zone(self):
        shas = {self._build(f"{i}.pyz", tz)[1] for i, tz in enumerate(("UTC", "America/Bogota", "Asia/Tokyo"))}
        self.assertEqual(len(shas), 1)

    def test_runs_as_a_zipapp(self):
        path, _ = self._build("run.pyz", "America/Bogota")
        self.assertTrue(path.read_bytes().startswith(b"#!/usr/bin/env python3\n"))
        self.assertTrue(os.access(path, os.X_OK))
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
        self.assertIn("__main__.py", names)
        self.assertIn("rog_monitor/cli.py", names)
        self.assertIn("rich/__init__.py", names)
        self.assertEqual(names, sorted(names))
        out = subprocess.run([sys.executable, str(path), "--version"], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("rog-monitor", out.stdout)


if __name__ == "__main__":
    unittest.main()
