"""Predictive disk failure from the cached SMART values (disk_depth.smart_risk), the backend
key smart_risk next to smart_cached, and the one-per-episode alert."""
import unittest
from unittest import mock

from rog_monitor import sysinfo
from rog_monitor.alerts import AlertEngine
from rog_monitor.disk_depth import RISK_REASONS, smart_risk
from rog_monitor.i18n import STRINGS, Translator

HEALTHY = {"health_passed": True, "critical_warning": 0, "percentage_used": 3, "media_errors": 0,
           "available_spare": 100, "available_spare_threshold": 10, "reallocated": None,
           "pending_sectors": None, "uncorrectable": None, "stale": False, "age_s": 60}


class Risk(unittest.TestCase):
    def test_none_without_a_reading_and_ok_when_healthy(self):
        self.assertIsNone(smart_risk(None))
        self.assertIsNone(smart_risk("x"))
        self.assertEqual(smart_risk(HEALTHY), {"level": "ok", "reasons": [], "stale": False, "age_s": 60})
        self.assertEqual(smart_risk({})["level"], "ok")  # missing values are not guesses

    def test_each_sign(self):
        cases = [
            ({"health_passed": False}, "crit", ["health_failed"]),
            ({"critical_warning": 1}, "crit", ["spare_low"]),
            ({"critical_warning": 2}, "warn", ["nvme_temp"]),
            ({"critical_warning": 4}, "crit", ["degraded"]),
            ({"critical_warning": 8}, "crit", ["read_only"]),
            ({"critical_warning": 16}, "warn", ["backup_failed"]),
            ({"available_spare": 9, "available_spare_threshold": 10}, "crit", ["spare_low"]),
            ({"available_spare": 0, "available_spare_threshold": 0}, "ok", []),
            ({"percentage_used": 90}, "warn", ["wear_high"]),
            ({"percentage_used": 100}, "crit", ["worn_out"]),
            ({"media_errors": 1}, "warn", ["media_errors"]),
            ({"reallocated": 8}, "warn", ["reallocated"]),
            ({"pending_sectors": 1}, "warn", ["pending"]),
            ({"uncorrectable": 2}, "crit", ["uncorrectable"]),
            ({"reallocated": True, "media_errors": float("nan")}, "ok", []),
        ]
        for extra, level, reasons in cases:
            with self.subTest(extra=extra):
                r = smart_risk({**HEALTHY, **extra})
                self.assertEqual((r["level"], r["reasons"]), (level, reasons))

    def test_worst_first_and_spare_once(self):
        r = smart_risk({**HEALTHY, "critical_warning": 1, "available_spare": 1, "reallocated": 3,
                        "health_passed": False, "percentage_used": 95, "stale": True})
        self.assertEqual(r["reasons"], ["health_failed", "spare_low", "reallocated", "wear_high"])
        self.assertTrue(r["stale"])

    def test_every_reason_has_its_text_in_8_languages(self):
        for lang in ("es", "en", "fr", "it", "pt", "zh", "ja", "ko"):
            for code in RISK_REASONS:
                self.assertIn(f"smart_r_{code}", STRINGS[lang], f"{lang}.{code}")
            self.assertIn("alert_smart", STRINGS[lang])


class Backend(unittest.TestCase):
    def test_smart_info_carries_the_risk_and_the_new_counters(self):
        cache = {"/dev/sda": {"ts_epoch": 1000, "ok": True, "health_passed": True, "pending_sectors": 4,
                              "reallocated": 0, "uncorrectable": 0, "available_spare": None}}
        out = sysinfo.smart_info("sda", cache, now=1060)
        self.assertEqual(out["smart_cached"]["pending_sectors"], 4)
        self.assertEqual(out["smart_risk"]["level"], "warn")
        self.assertEqual(out["smart_risk"]["reasons"], ["pending"])
        old = sysinfo.smart_info("sda", {"/dev/sda": {"ts_epoch": 1000, "health_passed": True}}, now=1060)
        self.assertEqual(old["smart_risk"]["level"], "ok")
        self.assertIsNone(sysinfo.smart_info("sdb", {}, now=1)["smart_risk"])


class Alert(unittest.TestCase):
    def setUp(self):
        p = mock.patch("rog_monitor.alerts.subprocess.Popen")
        self.popen = p.start()
        self.addCleanup(p.stop)
        self.e = AlertEngine({"alerts": {"cooldown_seconds": 60}, "notifications": True}, Translator("en"))
        self.e._notify_bin = "/usr/bin/notify-send"
        self.now = 1000.0
        self.e._clock = lambda: self.now

    def run_ticks(self, disks, n=1):
        for _ in range(n):
            self.now += 120
            self.e._check_memory_disk({"disk_io": disks}, 5)

    def test_one_event_and_notification_per_episode(self):
        sick = {"dev": "sda", "model": "Disk X", "smart_risk": smart_risk({"pending_sectors": 2})}
        self.run_ticks([sick], 5)
        events = [e for e in self.e.events if e[4]["key"] == "smart_sda"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0][1], "warn")
        self.assertIn("Disk X", events[0][2])
        self.assertIn("pending sectors", events[0][2])
        self.assertEqual(self.popen.call_count, 1)
        # gone, then back: a new episode
        self.run_ticks([{"dev": "sda", "smart_risk": smart_risk({})}])
        self.run_ticks([{**sick, "smart_risk": smart_risk({"uncorrectable": 1})}])
        self.assertEqual(self.popen.call_count, 2)
        self.assertEqual(self.e.events[-1][1], "crit")

    def test_no_reading_or_bad_rows_say_nothing(self):
        self.run_ticks([{"dev": "sda", "smart_risk": None}, "junk", {"dev": 3}, {"dev": "sdb"}], 3)
        self.assertEqual(len(self.e.events), 0)


if __name__ == "__main__":
    unittest.main()
