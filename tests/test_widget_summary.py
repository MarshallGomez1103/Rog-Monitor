"""--json-summary (widget_summary.summarize): small summary for the plasmoid.

Uses the real snapshot recorded in tests/fixtures/snapshot-v1.json and degraded
variants (no GPU, no sensors, garbage values). Pure function: nothing reads /sys.
"""

import copy
import json
import unittest
from pathlib import Path

from rog_monitor.widget_summary import SUMMARY_SCHEMA, level, summarize

FIXTURES = Path(__file__).parent / "fixtures"
FIXTURE = json.loads((FIXTURES / "snapshot-v1.json").read_text())


class Summarize(unittest.TestCase):
    def test_real_snapshot_fields(self):
        s = summarize(FIXTURE)
        self.assertEqual(s["schema"], SUMMARY_SCHEMA)
        self.assertEqual(s["version"], FIXTURE["version"])
        self.assertEqual(s["cpu"], {"temp": 62.0, "usage": 3.4, "level": "ok"})
        self.assertEqual(s["gpu"]["name"], "NVIDIA GeForce RTX 4060 Laptop GPU")
        self.assertEqual((s["gpu"]["temp"], s["gpu"]["usage"], s["gpu"]["level"]), (51.0, 2.0, "ok"))
        self.assertEqual(s["profile"], "performance")

    def test_recorded_summary_fixture_matches(self):
        # tests/fixtures/summary-v1.json is the contract the plasmoid reads
        # (desktop/test/plasma-widget.test.js). If it changes, re-record both sides.
        recorded = json.loads((FIXTURES / "summary-v1.json").read_text())
        self.assertEqual(summarize(FIXTURE), recorded)

    def test_output_is_small_and_strict_json(self):
        text = json.dumps(summarize(FIXTURE), allow_nan=False)
        self.assertLess(len(text), 400)
        self.assertEqual(set(json.loads(text)), {"schema", "version", "ts", "cpu", "gpu", "profile"})

    def test_levels_follow_temp_colors_thresholds(self):
        snap = copy.deepcopy(FIXTURE)
        snap["limits"] = {"cpu": [70, 85, 92], "gpu": [60, 75, 83]}
        for temp, want in ((84.9, "ok"), (85, "hot"), (91.9, "hot"), (92, "crit"), (105, "crit")):
            snap["cpu"]["avg"] = temp
            with self.subTest(temp=temp):
                self.assertEqual(summarize(snap)["cpu"]["level"], want)
        snap["gpu"]["active"]["temp"] = 76
        self.assertEqual(summarize(snap)["gpu"]["level"], "hot")

    def test_custom_limits_are_used_and_bad_limits_fall_back(self):
        self.assertEqual(level(50, (30, 40, 45)), "crit")
        snap = copy.deepcopy(FIXTURE)
        snap["cpu"]["avg"] = 50
        snap["limits"] = {"cpu": [30, 40, 45]}
        self.assertEqual(summarize(snap)["cpu"]["level"], "crit")
        # gpu missing in limits and garbage cpu -> default thresholds
        snap["limits"] = {"cpu": ["x", None]}
        self.assertEqual(summarize(snap)["cpu"]["level"], "ok")
        self.assertEqual(summarize(snap)["gpu"]["level"], "ok")

    def test_cpu_temp_falls_back_to_package(self):
        snap = copy.deepcopy(FIXTURE)
        snap["cpu"]["avg"] = None
        self.assertEqual(summarize(snap)["cpu"]["temp"], 69.0)

    def test_no_gpu_no_sensors_is_na_not_zero(self):
        snap = {"cpu": {"usage": 1.0}, "gpu": {"active": None}, "version": "22.0.0"}
        s = summarize(snap)
        self.assertEqual(s["cpu"], {"temp": None, "usage": 1.0, "level": "na"})
        self.assertEqual(s["gpu"], {"name": None, "temp": None, "usage": None, "level": "na"})
        self.assertIsNone(s["profile"])
        self.assertIsNone(s["ts"])

    def test_garbage_is_tolerated(self):
        for snap in (None, [], "x", {"cpu": "x", "gpu": 3}, {"cpu": {"avg": float("nan"), "usage": True}}):
            with self.subTest(snap=snap):
                s = summarize(snap)
                self.assertIsNone(s["cpu"]["temp"])
                self.assertIsNone(s["cpu"]["usage"])
                json.dumps(s, allow_nan=False)

    def test_profile_normalisation_and_fallback(self):
        self.assertEqual(summarize({"ppd_profile": "quiet"})["profile"], "power-saver")
        self.assertEqual(summarize({"ppd_profile": None, "asus_profile": "balanced"})["profile"], "balanced")
        self.assertEqual(summarize({"ppd_profile": "  ", "asus_profile": "quiet"})["profile"], "power-saver")

    def test_ts_keeps_millisecond_precision(self):
        self.assertEqual(summarize({"ts": 1700000000.12345})["ts"], 1700000000.123)


if __name__ == "__main__":
    unittest.main()
