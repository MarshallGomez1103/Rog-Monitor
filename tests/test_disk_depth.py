"""Profundidad de discos: temperatura de todos los discos, TRIM y autoprueba SMART (fixtures)."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import disk_depth, sysinfo, ui
from rog_monitor.disk_depth import (DiskTemps, TrimReader, continuous_trim, normalize_self_test,
                                    read_trim_timer, run_tool)
from rog_monitor.i18n import Translator
from rog_monitor.provenance_view import self_test_text, temps_line, trim_line

LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")


def write(base: Path, rel: str, text: str) -> Path:
    path = base / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


class Temps(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sys = Path(self.tmp.name)
        # NVMe: hwmon colgado del controlador (block/nvme0n1/device -> nvme0)
        write(self.sys, "block/nvme0n1/device/hwmon3/name", "nvme\n")
        write(self.sys, "block/nvme0n1/device/hwmon3/temp1_input", "41850\n")
        # SATA con drivetemp: hwmon bajo el dispositivo SCSI
        write(self.sys, "block/sda/device/hwmon/hwmon5/name", "drivetemp\n")
        write(self.sys, "block/sda/device/hwmon/hwmon5/temp1_input", "35000\n")
        # sensor roto (fuera de rango) y disco sin sensor
        write(self.sys, "block/sdb/device/hwmon/hwmon6/name", "drivetemp\n")
        write(self.sys, "block/sdb/device/hwmon/hwmon6/temp1_input", "-100000\n")
        (self.sys / "block/sdc/device").mkdir(parents=True)

    def test_sources_and_fallbacks(self):
        clock = Clock()
        temps = DiskTemps(str(self.sys), clock)
        nvme = temps.info("nvme0n1")
        self.assertEqual((nvme["c"], nvme["source"]), (41.9, "hwmon"))
        self.assertTrue(nvme["path"].endswith("block/nvme0n1/device/hwmon3/temp1_input"))
        self.assertEqual(temps.info("sda")["source"], "drivetemp")
        cache = {"temp_c": 33, "age_s": 7200}
        broken = temps.info("sdb", smart_cached=cache)  # sensor roto -> caché SMART con edad
        self.assertEqual((broken["c"], broken["source"], broken["age_s"]), (33, "smart_cache", 7200))
        self.assertEqual(temps.info("sdc"), {"c": None, "source": None, "path": None, "age_s": None})
        self.assertEqual(temps.info("sdc", smart_cached={"temp_c": None})["source"], None)
        # NVMe multipath sin hwmon bajo block/: temperatura del controlador ya leída
        multi = temps.info("nvme1n1", {"nvme1": 50.0})
        self.assertEqual((multi["c"], multi["source"]), (50.0, "hwmon"))
        # las rutas se cachean; tras HWMON_RESCAN_S se redescubren (hotplug)
        write(self.sys, "block/sdc/device/hwmon/hwmon9/temp1_input", "30000\n")
        self.assertIsNone(temps.info("sdc")["c"])
        clock.t += disk_depth.HWMON_RESCAN_S + 1
        found = temps.info("sdc")
        self.assertEqual((found["c"], found["source"]), (30.0, "hwmon"))  # sin `name`: hwmon
        write(self.sys, "block/sdc/device/hwmon/hwmon9/temp1_input", "garbage\n")
        self.assertIsNone(temps.info("sdc")["c"])


class FakeRunner:
    def __init__(self, outputs):
        self.outputs, self.calls = list(outputs), []

    def __call__(self, argv, timeout=3.0):
        self.calls.append(argv)
        return self.outputs.pop(0) if self.outputs else None


SHOW = ("LastTriggerUSec=@1765090801\nNextElapseUSecRealtime=@1765695600\nActiveState=active\n"
        "LoadState=loaded\nUnitFileState=enabled\nOther=x\n")


class Trim(unittest.TestCase):
    def test_timer_states(self):
        run = FakeRunner([SHOW])
        t = read_trim_timer(run, has_systemd=True)
        self.assertEqual((t["available"], t["last_epoch"], t["next_epoch"]), (True, 1765090801, 1765695600))
        self.assertEqual((t["active_state"], t["unit_file_state"]), ("active", "enabled"))
        self.assertIn("--timestamp=unix", run.calls[0])
        self.assertEqual(run.calls[0][:3], ["systemctl", "show", "fstrim.timer"])
        self.assertIn("LastTriggerUSec", t["source"])
        # systemd viejo: rechaza --timestamp -> reintento sin él; fechas en texto se conservan
        old = FakeRunner([None, "LastTriggerUSec=Mon 2025-12-01 00:00:00 -05\nNextElapseUSecRealtime=\n"
                                "ActiveState=active\nLoadState=loaded\n"])
        t = read_trim_timer(old, has_systemd=lambda: True)
        self.assertNotIn("--timestamp=unix", old.calls[1])
        self.assertEqual((t["last_epoch"], t["last_raw"], t["next_raw"]), (None, "Mon 2025-12-01 00:00:00 -05", None))
        never = read_trim_timer(FakeRunner(["LastTriggerUSec=n/a\nActiveState=inactive\nLoadState=loaded\n"]), True)
        self.assertEqual((never["last_epoch"], never["active_state"]), (None, "inactive"))
        zero = read_trim_timer(FakeRunner(["LastTriggerUSec=@0\nActiveState=active\n"]), True)
        self.assertIsNone(zero["last_epoch"])
        self.assertEqual(read_trim_timer(FakeRunner(["LoadState=not-found\nActiveState=inactive\n"]), True)["reason"],
                         "not_found")
        self.assertEqual(read_trim_timer(FakeRunner([None, None]), True)["reason"], "error")
        none = FakeRunner([])
        self.assertEqual(read_trim_timer(none, has_systemd=False)["reason"], "no_systemd")
        self.assertEqual(none.calls, [])  # sin systemd no se lanza nada
        with mock.patch.object(disk_depth, "_has_systemd", return_value=False):
            self.assertEqual(read_trim_timer(none)["reason"], "no_systemd")

    def test_continuous_discard_from_mounts(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = Path(tmp)
            write(proc, "mounts",
                  "/dev/nvme0n1p2 / btrfs rw,noatime,ssd,discard=async,space_cache=v2 0 0\n"
                  "/dev/nvme0n1p2 /home btrfs rw,noatime,discard=async 0 0\n"
                  "/dev/nvme0n1p2 /home btrfs rw,noatime,discard=async 0 0\n"
                  "/dev/sda1 /mnt/My\\040Data ext4 rw,discard 0 0\n"
                  "/dev/sdb1 /mnt/b ext4 rw,nodiscard 0 0\n"
                  "tmpfs /tmp tmpfs rw,discard 0 0\n"
                  "/dev/sdc1 /mnt/c vfat rw 0 0\n"
                  "broken line\n")
            got = continuous_trim(str(proc), "/nonexistent")  # sin sysfs: heurística por nombre
        self.assertEqual([(g["mount"], g["option"]) for g in got],
                         [("/", "discard=async"), ("/home", "discard=async"), ("/mnt/My Data", "discard")])
        self.assertEqual([g["device"] for g in got], ["nvme0n1", "nvme0n1", "sda"])
        seen = []
        continuous_trim("/nonexistent/proc", resolve=lambda d, s: seen.append(d))
        self.assertEqual(seen, [])
        self.assertEqual(continuous_trim("/nonexistent/proc"), [])

    def test_reader_caches_ten_minutes(self):
        clock = Clock()
        run = FakeRunner([SHOW, SHOW])
        with tempfile.TemporaryDirectory() as tmp:
            write(Path(tmp), "mounts", "")
            r = TrimReader(proc_root=tmp, sys_root="/nonexistent", runner=run, has_systemd=True,
                           clock=clock, wall=lambda: 1765000000.5)
            first = r.read()
            clock.t += disk_depth.TRIM_TTL_S - 1
            self.assertIs(r.read(), first)
            self.assertEqual(len(run.calls), 1)
            clock.t += 2
            r.read()
            self.assertEqual(len(run.calls), 2)
        self.assertEqual(first["ts_epoch"], 1765000000)
        self.assertEqual(disk_depth.TRIM_TTL_S, 600)


class RunTool(unittest.TestCase):
    def test_missing_failing_and_ok(self):
        self.assertIsNone(run_tool(["definitely-not-a-real-tool-xyz"]))
        self.assertIsNone(run_tool(["false"]))
        self.assertEqual(run_tool(["printf", "a=b"]), "a=b")
        with mock.patch.object(disk_depth.subprocess, "run", side_effect=OSError("x")):
            self.assertIsNone(run_tool(["true"]))


class SelfTest(unittest.TestCase):
    def test_normalize(self):
        self.assertIsNone(normalize_self_test(None))
        self.assertIsNone(normalize_self_test("x"))
        st = normalize_self_test({"count": 2, "in_progress": False, "remaining_percent": None,
                                  "last": {"type": "Short", "result": "Completed without error",
                                           "passed": True, "power_on_hours": 1200}}, 1234)
        self.assertEqual(st["last"]["hours_ago"], 34)
        self.assertEqual(st["count"], 2)
        bad = normalize_self_test({"count": -1, "in_progress": "yes", "remaining_percent": "50",
                                   "last": {"type": 3, "result": "  ", "passed": "no", "power_on_hours": True}}, 10)
        self.assertEqual(bad, {"count": None, "in_progress": False, "remaining_percent": None,
                               "last": {"type": None, "result": None, "passed": None,
                                        "power_on_hours": None, "hours_ago": None}})
        # horas actuales menores que las de la prueba (caché incoherente): sin «hace»
        self.assertIsNone(normalize_self_test({"last": {"power_on_hours": 50}}, 10)["last"]["hours_ago"])
        self.assertEqual(len(normalize_self_test({"last": {"type": "x" * 300}})["last"]["type"]), 80)

    def test_smart_cached_backward_and_forward_compatible(self):
        old = {"ts_epoch": 1000, "ok": True, "health_passed": True, "power_on_hours": 10}
        c = sysinfo.smart_cached(old, now=2000)
        self.assertIsNone(c["power_cycles"])
        self.assertIsNone(c["self_test"])
        new = {**old, "power_cycles": 77, "self_test": {"count": 0, "last": None}}
        c = sysinfo.smart_cached(new, now=2000)
        self.assertEqual(c["power_cycles"], 77)
        self.assertEqual(c["self_test"], {"count": 0, "in_progress": False, "remaining_percent": None, "last": None})

    def test_text_in_every_language(self):
        last = {"type": "Short offline", "result": "Completed without error", "passed": True,
                "power_on_hours": 1200, "hours_ago": 34}
        for lang in LANGS:
            t = Translator(lang)
            self.assertEqual(self_test_text(None, t), t("disk.selftest_unknown"))
            self.assertEqual(self_test_text({"count": 0, "last": None}, t), t("disk.selftest_none"))
            self.assertIn("70", self_test_text({"in_progress": True, "remaining_percent": 70}, t))
            ok = self_test_text({"last": last}, t)
            self.assertTrue(ok.startswith("✓ Short offline · Completed without error · "))
            self.assertIn("1200", ok)
            self.assertIn("34", ok)
        t = Translator("en")
        self.assertEqual(self_test_text({"in_progress": True}, t), "in progress (?% left)")
        self.assertEqual(self_test_text({"last": {"passed": False, "power_on_hours": 9}}, t), "✗ · at power-on hour 9")
        self.assertEqual(self_test_text({"last": {}}, t), "?")


def sys_state(**over):
    sysd = {
        "disk_io": [
            {"dev": "nvme0n1", "temp_info": {"c": 41.4, "source": "hwmon"}},
            {"dev": "sda", "temp_info": {"c": 35, "source": "drivetemp"}},
            {"dev": "sdb", "temp_info": {"c": 33, "source": "smart_cache", "age_s": 7300}},
            {"dev": "sdc", "temp_info": {"c": None, "source": None}},
            {"dev": "old"},  # backend viejo sin temp_info
        ],
        "trim": {"timer": {"available": True, "active_state": "active", "last_epoch": 1765090801,
                           "next_epoch": 1765695600},
                 "continuous": [{"mount": "/", "device": "nvme0n1", "option": "discard=async"}]},
    }
    sysd.update(over)
    return sysd


class TuiLines(unittest.TestCase):
    def test_temps_and_trim_lines(self):
        t = Translator("en")
        self.assertEqual(temps_line(sys_state(), t),
                         "Temperatures: nvme0n1 41°C · sda 35°C drivetemp · sdb 33°C SMART cache read 2 h ago · no sensor: sdc")
        many = {"disk_io": [{"dev": f"vd{c}", "temp_info": {"c": None}} for c in "abcdefg"]}
        self.assertEqual(temps_line(many, t), "Temperatures: no sensor: vda, vdb, vdc, vdd, vde, vdf …")
        self.assertIsNone(temps_line({"disk_io": []}, t))
        self.assertIsNone(temps_line({"disk_io": [{"dev": "x"}]}, t))
        self.assertIsNone(temps_line(None, t))
        line = trim_line(sys_state(), t)
        self.assertTrue(line.startswith("TRIM: periodic (fstrim.timer) · last 20"))
        self.assertIn("next 20", line)
        self.assertTrue(line.endswith("continuous (discard): /"))
        cases = {
            "TRIM: timer inactive": {"available": True, "active_state": "inactive"},
            "TRIM: periodic (fstrim.timer) · last never": {"available": True, "active_state": "active"},
            "TRIM: periodic (fstrim.timer) · last Mon · next Tue": {"available": True, "active_state": "active",
                                                                  "last_raw": "Mon", "next_raw": "Tue"},
            "TRIM: no systemd: the timer cannot be read": {"available": False, "reason": "no_systemd"},
            "TRIM: fstrim.timer not installed": {"available": False, "reason": "not_found"},
            "TRIM: could not read fstrim.timer": {"available": False, "reason": "error"},
        }
        for expected, timer in cases.items():
            self.assertEqual(trim_line({"trim": {"timer": timer, "continuous": []}}, t), expected)
        self.assertIsNone(trim_line({"trim": None}, t))
        self.assertEqual(trim_line({"trim": {"timer": None}}, t), "TRIM: could not read fstrim.timer")

    def test_system_panel_shows_depth_lines_only_with_room(self):
        try:
            from tests.test_tui_render import fixture_state, lines_of
        except ModuleNotFoundError:
            from test_tui_render import fixture_state, lines_of
        state = fixture_state()
        state["sys"].update(sys_state())
        disk = state["sys"]["disks"][0]
        disk["smart"] = {"smartctl": True, "type": "nvme", "has_cache": True}
        disk["smart_cached"] = {"ok": True, "health_passed": True, "age_s": 60, "stale": False,
                                "self_test": {"count": 1, "in_progress": False, "last": {
                                    "type": "Short", "result": "Completed: read failure", "passed": False,
                                    "power_on_hours": 10, "hours_ago": 2}}}
        th = ui.THEMES["rog"]
        for lang in LANGS:
            t = Translator(lang)
            full = "\n".join(lines_of(ui.system_panel(state, t, th, smart=True), 400))
            self.assertIn(t("disk.temps"), full)
            self.assertIn("TRIM", full)
            self.assertIn(t("disk.selftest"), full)
            self.assertIn("✗ Short", full)
            lean = "\n".join(lines_of(ui.system_panel(state, t, th, smart=False), 400))
            self.assertNotIn(t("disk.temps"), lean)
            self.assertNotIn("disk.", full)


class SysReaderIntegration(unittest.TestCase):
    def test_read_adds_temp_info_and_trim(self):
        with tempfile.TemporaryDirectory() as home:
            cache = Path(home, "rog-monitor", "smart.json")
            cache.parent.mkdir()
            cache.write_text(json.dumps({"/dev/sda": {"ts_epoch": 1, "ok": True, "temp_c": 31}}))
            sysinfo._smart_file_memo = (None, None)
            r = sysinfo.SysReader({}, proc_root=str(Path(home, "proc")), sys_root=str(Path(home, "sys")))
            r.trim = mock.Mock(read=mock.Mock(return_value={"timer": {"available": False}, "continuous": []}))
            with mock.patch.dict(os.environ, {"XDG_CACHE_HOME": home}), \
                    mock.patch.object(sysinfo, "get_dmi", return_value={}), \
                    mock.patch.object(sysinfo.os, "getloadavg", return_value=(0, 0, 0)), \
                    mock.patch.object(r, "_disks", return_value=[{"block_dev": "nvme0n1"}]), \
                    mock.patch.object(r, "_disk_io", return_value=[{"dev": "sda"}]):
                snap = r.read()
                self.assertEqual(snap["trim"], {"timer": {"available": False}, "continuous": []})
                self.assertEqual(snap["disk_io"][0]["temp_info"]["source"], "smart_cache")
                self.assertEqual(snap["disk_io"][0]["temp_info"]["c"], 31)
                self.assertIsNone(snap["disks"][0]["temp_info"]["c"])
                r.trim.read.side_effect = RuntimeError("boom")  # TRIM nunca tumba `sys`
                self.assertIsNone(r.read()["trim"])
        json.dumps(snap)


if __name__ == "__main__":
    unittest.main()
