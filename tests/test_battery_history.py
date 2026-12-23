"""Battery charge and power kept per minute, for the 24 hour graphs of the Battery page.

Smallest interface exercised here:
  * ``App.sample()`` hands the battery reading (``{"capacity": %, "watts": W}`` or None) to the
    history, under the same switch and retention as the rest.
  * ``history_store.query()`` also returns ``battery: {"pct": [...], "watts": [...]}``, one entry
    per bucket of ``t``, the average of what was read, None where nothing was.
"""

import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import history_store

try:
    from test_app_orchestration import AppCase
except ImportError:  # pragma: no cover - depends on how the tests are discovered
    from tests.test_app_orchestration import AppCase

START = 980.0  # fake clock: the first second of a minute


class BatteryHistory(AppCase):
    def setUp(self):
        super().setUp()
        self.data = Path(self.tmp.name) / "share" / "rog-monitor"
        p = mock.patch.object(history_store, "DATA_DIR", self.data)
        p.start()
        self.addCleanup(p.stop)
        self.app = self.make_app(history={"enabled": True, "retention_days": 7})
        self.addCleanup(self.app._stop_history)
        self.clock.now = START

    def run_ticks(self, battery, seconds):
        self.app.battery.read.return_value = battery
        for _ in range(seconds):
            self.app.sample()
            self.clock.now += 1

    def query(self, range_key="24h"):
        q = history_store.query(range_key, self.data / history_store.DB_NAME, now=self.clock.time())
        self.assertTrue(q["ok"])
        for key in ("pct", "watts"):
            self.assertEqual(len(q["battery"][key]), len(q["t"]), key)
        return q

    def kept(self, key, range_key="24h"):
        return [v for v in self.query(range_key)["battery"][key] if v is not None]

    def test_charge_and_watts_are_averaged_per_minute_also_across_a_restart(self):
        self.app._start_history()
        self.run_ticks({"capacity": 80, "watts": 10.0}, 30)
        self.app._stop_history()  # the app is closed and opened again inside the same minute
        self.app._start_history()
        self.run_ticks({"capacity": 78, "watts": 20.0}, 30)
        self.app._stop_history()
        self.assertEqual(self.kept("pct"), [79.0])
        self.assertEqual(self.kept("watts"), [15.0])

    def test_a_missing_reading_is_a_gap_never_zero(self):
        self.app._start_history()
        self.run_ticks({"capacity": 50, "watts": None}, 60)
        self.clock.now += 600
        self.run_ticks(None, 60)  # no battery
        self.app._stop_history()
        self.assertEqual(self.kept("pct"), [50.0])
        self.assertEqual(self.kept("watts"), [])

    def test_the_history_switch_and_the_retention_apply(self):
        off = self.make_app(history={"enabled": False})
        off._start_history()
        off.sample()
        off._stop_history()
        self.assertFalse((self.data / history_store.DB_NAME).exists())
        self.assertEqual(self.kept("pct"), [])

        self.app._start_history()
        self.run_ticks({"capacity": 90, "watts": 5.0}, 60)
        self.app._stop_history()
        self.assertEqual(self.kept("pct", "30d"), [90.0])
        self.clock.now += 8 * 86400  # past the 7 days kept
        self.app._start_history()
        self.run_ticks({"capacity": 60, "watts": 5.0}, 60)
        self.app._stop_history()
        self.assertEqual(self.kept("pct", "30d"), [60.0])


class OlderDatabase(unittest.TestCase):
    def test_a_database_without_battery_data_still_reads(self):
        tmp = Path(tempfile.mkdtemp(prefix="roghistb-"))
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        path = tmp / history_store.DB_NAME
        db = sqlite3.connect(path)
        with db:
            db.execute(history_store._CREATE)
            db.execute("INSERT INTO minutes (ts, n, cpu_temp_avg) VALUES (1699999980, 60, 55.0)")
        db.close()
        q = history_store.query("24h", path, now=1700000040)
        self.assertTrue(q["ok"])
        self.assertEqual(q["rows"], 1)
        self.assertEqual(q["battery"], {"pct": [None] * len(q["t"]), "watts": [None] * len(q["t"])})


if __name__ == "__main__":
    unittest.main()
