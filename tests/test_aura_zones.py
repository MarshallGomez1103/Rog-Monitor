"""Zonas del teclado para el modo música (aura.zone_support y lecturas).

Todo pasa por el runner capturador de test_aura_payloads: nada se ejecuta de
verdad y se comprueba que el descubrimiento de zonas SOLO lee (busctl
get-property + `asusctl ... --help`), sin escribir al teclado.
"""

import contextlib
import io
import json
import unittest

from rog_monitor import aura

try:
    from tests.test_aura_payloads import ASUSCTL, AuraCase
except ModuleNotFoundError:
    from test_aura_payloads import ASUSCTL, AuraCase

STATIC_HELP_WITH_ZONE = (
    "Options:\n  -c, --colour <COLOUR>\n"
    "  -z, --zone <ZONE>  set the zone for this effect e.g, 0, 1, one, logo, lightbar-left\n"
)


class ParseUintArray(unittest.TestCase):
    def test_valid_arrays(self):
        self.assertEqual(aura._parse_dbus_uint_array("au 4 1 2 3 4"), [1, 2, 3, 4])
        self.assertEqual(aura._parse_dbus_uint_array("au 0"), [])
        self.assertEqual(aura._parse_dbus_uint_array("  au 1 5\n"), [5])

    def test_anything_else_is_none(self):
        for out in ("", None, "au", "as 1 \"x\"", "au 3 1 2", "au 1 2 3", "au x 1", "u 1 1"):
            with self.subTest(out=out):
                self.assertIsNone(aura._parse_dbus_uint_array(out))


class ZoneSupport(unittest.TestCase):
    def test_four_key_zones_with_flag(self):
        self.assertEqual(aura.zone_support([1, 2, 3, 4], STATIC_HELP_WITH_ZONE), {
            "supported": True, "count": 4, "ids": ["1", "2", "3", "4"], "reason_code": None})

    def test_logo_lightbar_and_none_are_ignored_and_order_is_left_to_right(self):
        res = aura.zone_support([7, 0, 3, 1, 5, 6, 3], STATIC_HELP_WITH_ZONE)
        self.assertEqual(res["ids"], ["1", "3"])
        self.assertEqual(res["count"], 2)

    def test_single_zone_fallbacks(self):
        cases = [
            (None, STATIC_HELP_WITH_ZONE, "zones_unknown"),
            ([1, 2, 3, 4], None, "zone_flag_missing"),
            ([1, 2, 3, 4], "Options:\n  -c, --colour <COLOUR>\n", "zone_flag_missing"),
            ([], STATIC_HELP_WITH_ZONE, "single_zone"),
            ([1], STATIC_HELP_WITH_ZONE, "single_zone"),
            ([0, 5, 6, 7], STATIC_HELP_WITH_ZONE, "single_zone"),
        ]
        for nums, helptext, reason in cases:
            with self.subTest(nums=nums, reason=reason):
                self.assertEqual(aura.zone_support(nums, helptext), {
                    "supported": False, "count": 1, "ids": [], "reason_code": reason})


class ZoneDiscovery(AuraCase):
    def _zones(self, value):
        self.cap.on(lambda c: c[0] == "busctl" and c[-1] == "SupportedBasicZones", value)

    def _static_help(self, value):
        self.cap.on(lambda c: c == [ASUSCTL, "aura", "effect", "static", "--help"], value)

    def test_snapshot_reports_zones_and_only_reads(self):
        self._zones((True, "au 4 1 2 3 4"))
        self._static_help((True, STATIC_HELP_WITH_ZONE))
        snap = aura.AuraManager().snapshot(force=True)
        self.assertEqual(snap["music"]["zones"]["ids"], ["1", "2", "3", "4"])
        self.assertTrue(snap["music"]["zones"]["supported"])
        self.assertEqual(self.cap.applied(), [])
        prop = [c for c in self.cap.calls if c[-1] == "SupportedBasicZones"]
        self.assertEqual(prop, [["busctl", "--system", "get-property", "xyz.ljones.Asusd",
                                 "/xyz/ljones/aura/aura_0123", "xyz.ljones.Aura",
                                 "SupportedBasicZones"]])

    def test_static_help_is_read_once_per_manager(self):
        self._zones((True, "au 2 1 2"))
        self._static_help((True, STATIC_HELP_WITH_ZONE))
        mgr = aura.AuraManager()
        before = len([c for c in self.cap.calls if c[3:5] == ["static", "--help"]])
        mgr._zone_support()
        mgr._zone_support()
        after = len([c for c in self.cap.calls if c[3:5] == ["static", "--help"]])
        self.assertLessEqual(after - before, 1)

    def test_dbus_failures_fall_back_to_single_zone(self):
        self._static_help((True, STATIC_HELP_WITH_ZONE))
        for value in ((False, "boom"), (True, "garbage"), (True, "au 3 1 2")):
            with self.subTest(value=value):
                self._zones(value)
                self.assertEqual(aura.AuraManager()._zone_support()["reason_code"], "zones_unknown")

    def test_no_aura_path_is_unknown(self):
        self.cap.on(lambda c: c[0] == "busctl" and "tree" in c, (True, "nada"))
        self.assertEqual(aura.AuraManager()._zone_support()["reason_code"], "zones_unknown")

    def test_failed_static_help_means_no_zone_flag(self):
        self._zones((True, "au 4 1 2 3 4"))
        self._static_help((False, "error"))
        self.assertEqual(aura.AuraManager()._zone_support()["reason_code"], "zone_flag_missing")

    def test_without_asusctl_nothing_runs(self):
        self.with_asusctl = False
        mgr = aura.AuraManager()
        self.assertEqual(mgr._zone_support()["reason_code"], "zones_unknown")
        self.assertEqual(aura.zone_info()["reason_code"], "zones_unknown")
        self.assertEqual(self.cap.calls, [])

    def test_zones_cli_prints_json(self):
        self._zones((True, "au 4 1 2 3 4"))
        self._static_help((True, STATIC_HELP_WITH_ZONE))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = aura.main(["zones"])
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(buf.getvalue())["count"], 4)
        self.assertEqual(self.cap.applied(), [])


class ZoneApply(AuraCase):
    def test_transient_frame_does_not_overwrite_last_applied(self):
        aura.apply_state({"effect": "static", "colour": "112233"})
        res = aura.apply_state({"effect": "static", "colour": "ff0000", "zone": "2", "persist": False})
        self.assertTrue(res["ok"])
        self.assertEqual(self.cap.applied()[-1][-2:], ["--zone", "2"])
        self.assertEqual(self.store()["last_applied"]["colour"], "112233")
        self.assertIsNone(self.store()["last_applied"]["zone"])

    def test_persist_defaults_to_true(self):
        aura.apply_state({"effect": "static", "colour": "445566", "persist": "no"})
        self.assertEqual(self.store()["last_applied"]["colour"], "445566")

    def test_zone_failure_never_marks_static_unsupported(self):
        self.cap.on(lambda c: "--zone" in c, (True, "Error: not supported"))
        res = aura.apply_state({"effect": "static", "zone": "3", "persist": False})
        self.assertFalse(res["ok"])
        self.assertTrue(res["zone_failed"])
        self.assertFalse(self.aura_file.exists() and "static" in self.store()["unsupported_effects"])
        snap = aura.AuraManager().snapshot(force=True)
        self.assertIn("static", [fx["id"] for fx in snap["asus"]["effects"]])


if __name__ == "__main__":
    unittest.main()
