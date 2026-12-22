"""The `sensors` list of the snapshot.

Interface under test: `App.sample()` / `App.snapshot_json()` carry a top-level
`sensors` list, built from the hwmon tree (`hwmon.HWMON_ROOT`) on every tick:

    {"chip": <hwmon name>, "label": <as hwmon.temps()>, "temp_c": <float>, "kind": <str>}

`kind` is cpu, gpu, disk, wifi, board (the ACPI thermal zone) or other. A graphics
chip (amdgpu, nouveau) has a runtime state in `<chip dir>/device/power/runtime_status`;
while it reads "suspended" or "suspending" none of its temperature inputs is opened
and it reports no temperature. No sensors, or a reader that fails, gives `[]`.
Where the reader lives is free: nothing here names it.

The App is built by its real constructor over a temporary sysfs tree; every other
reader is a fake, so nothing touches the machine's /sys.
"""

import contextlib
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import app, hwmon

try:  # `unittest discover -s tests` or `-m unittest tests.…`
    from test_app_orchestration import CPU, FAN_META, SYS, VRAM, FakeClock, FakeConfig, reader
except ImportError:  # pragma: no cover - depends on how tests are discovered
    from tests.test_app_orchestration import (CPU, FAN_META, SYS, VRAM, FakeClock, FakeConfig,
                                              reader)

KINDS = {"cpu", "gpu", "disk", "wifi", "board", "other"}

# Every file opened while `opened_files()` is active, whatever API opened it.
_OPENED = None


def _record_open(event, args):
    if _OPENED is not None and event == "open" and isinstance(args[0], (str, bytes, os.PathLike)):
        _OPENED.append(os.fsdecode(args[0]))


sys.addaudithook(_record_open)


@contextlib.contextmanager
def opened_files():
    global _OPENED
    _OPENED = seen = []
    try:
        yield seen
    finally:
        _OPENED = None


def temp_inputs_read(seen, chip_dir: Path) -> list[str]:
    """Names of the temp*_input files of `chip_dir` among the opened paths."""
    target = os.path.realpath(chip_dir)
    real = (os.path.realpath(p) for p in seen)
    return sorted(os.path.basename(p) for p in real
                  if os.path.dirname(p) == target
                  and os.path.basename(p).startswith("temp") and p.endswith("_input"))


class FakeHwmon:
    """A sysfs tree shaped like the real one: class/hwmon/hwmonN links to
    devices/<slot>/hwmon/hwmonN, and hwmonN/device links back to devices/<slot>."""

    def __init__(self, root: Path):
        self.root = root
        self.class_dir = root / "class/hwmon"
        self.class_dir.mkdir(parents=True)
        self.count = 0

    def add(self, name: str, temps: dict | None = None, status: str = "unsupported") -> Path:
        """temps: {index: (millidegrees, label or None)}. Returns the chip directory."""
        node = f"hwmon{self.count}"
        slot = self.root / "devices" / f"slot{self.count}"
        self.count += 1
        chip = slot / "hwmon" / node
        chip.mkdir(parents=True)
        (slot / "power").mkdir()
        (chip / "name").write_text(name + "\n")
        (chip / "device").symlink_to("../..")
        for index, (millidegrees, label) in (temps or {}).items():
            (chip / f"temp{index}_input").write_text(f"{millidegrees}\n")
            if label:
                (chip / f"temp{index}_label").write_text(label + "\n")
        (self.class_dir / node).symlink_to(chip)
        self.set_status(chip, status)
        return chip

    def set_status(self, chip: Path, status: str) -> None:
        (chip / "../../power/runtime_status").resolve().write_text(status + "\n")


def build_app(case: unittest.TestCase, hwmon_root: Path) -> app.App:
    """The real App constructor on Linux, with fake readers and `hwmon_root` as sysfs."""
    tmp = tempfile.TemporaryDirectory()
    case.addCleanup(tmp.cleanup)
    fakes = {
        "CpuReader": reader(read=dict(CPU)),
        "CpuInfoReader": reader(read={}),
        "GpuReader": reader(read={"mode": "Hybrid", "pending": None, "pending_action": None,
                                  "supported": [], "active": None},
                            vram_processes=dict(VRAM), invalidate=None),
        "GpuInfoReader": reader(read={}),
        "FanReader": reader(read=[], meta=dict(FAN_META), persist_max=None),
        "RaplReader": reader(read_watts=None),
        "BatteryReader": reader(read=None),
        "SysReader": reader(read=dict(SYS)),
        "ProcReader": reader(read=[], by_core={}, top_memory=[]),
        "AlertEngine": mock.Mock(events=[]),
        "AuraManager": reader(snapshot=None),
        "PowerControl": reader(snapshot=None),
        "ProvenanceReader": reader(read=None),
        "PlatformProfileReader": reader(read=None),
        "DriverInventory": reader(read=None),
        "Config": FakeConfig(),
    }
    fakes["RaplReader"].available = False
    patches = [mock.patch.object(app, name, return_value=fake) for name, fake in fakes.items()]
    patches += [mock.patch.object(app, name, return_value=None)
                for name in ("asus_profile", "ppd_profile", "read_fps", "read_fps_low1")]
    patches += [
        mock.patch.object(app, "IS_WINDOWS", False),
        mock.patch.object(app, "IS_MAC", False),
        mock.patch.object(app, "time", FakeClock()),
        mock.patch.object(app, "ERROR_LOG", Path(tmp.name) / "error.log"),
        mock.patch.object(hwmon, "HWMON_ROOT", hwmon_root),
    ]
    for patcher in patches:
        patcher.start()
        case.addCleanup(patcher.stop)
    return app.App(types.SimpleNamespace(theme=None, lang=None, interval=None, no_gpu=False))


class SensorCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tree = FakeHwmon(Path(tmp.name) / "sys")

    def app(self) -> app.App:
        """Call once the chips are in place."""
        return build_app(self, self.tree.class_dir)

    def sensors(self, snapshot: dict) -> list[dict]:
        self.assertIn("sensors", snapshot)
        return snapshot["sensors"]

    def rows(self, snapshot: dict) -> list[tuple]:
        """(chip, label, temp_c, kind) of the sensors that report a temperature."""
        return sorted((s["chip"], s["label"], s["temp_c"], s["kind"])
                      for s in self.sensors(snapshot) if s["temp_c"] is not None)


class SensorList(SensorCase):
    def test_lists_every_temperature_with_its_chip_label_and_kind(self):
        self.tree.add("coretemp", {1: (55000, "Package id 0"), 2: (51000, "Core 0")})
        self.tree.add("iwlwifi_1", {1: (47000, None)})
        self.tree.add("acpitz", {1: (45500, None)})
        self.tree.add("asus")  # fans only, no temperature
        snapshot = self.app().sample()
        self.assertEqual(self.rows(snapshot), [
            ("acpitz", "temp1", 45.5, "board"),
            ("coretemp", "Core 0", 51.0, "cpu"),
            ("coretemp", "Package id 0", 55.0, "cpu"),
            ("iwlwifi_1", "temp1", 47.0, "wifi"),
        ])
        for sensor in self.sensors(snapshot):
            self.assertEqual(set(sensor), {"chip", "label", "temp_c", "kind"})

    def test_kind_of_cpu_gpu_and_disk_chips(self):
        expected = {"k10temp": "cpu", "amdgpu": "gpu", "nouveau": "gpu",
                    "nvme": "disk", "drivetemp": "disk", "mystery_chip": "other"}
        for name in expected:
            self.tree.add(name, {1: (40000, None)}, status="active")
        got = {s["chip"]: s["kind"] for s in self.sensors(self.app().sample())}
        self.assertEqual(got, expected)

    def test_a_memory_module_sensor_gets_one_of_the_known_kinds(self):
        self.tree.add("spd5118", {1: (42000, None)})
        sensors = self.sensors(self.app().sample())
        self.assertEqual([s["chip"] for s in sensors], ["spd5118"])
        self.assertIn(sensors[0]["kind"], KINDS)

    def test_two_chips_with_the_same_name_are_both_listed(self):
        self.tree.add("nvme", {1: (38000, "Composite")})
        self.tree.add("nvme", {1: (44000, "Composite")})
        self.assertEqual(self.rows(self.app().sample()), [
            ("nvme", "Composite", 38.0, "disk"),
            ("nvme", "Composite", 44.0, "disk"),
        ])

    def test_no_temperature_sensors_gives_an_empty_list(self):
        self.tree.add("asus")
        self.assertEqual(self.sensors(self.app().sample()), [])

    def test_a_missing_hwmon_tree_gives_an_empty_list(self):
        application = build_app(self, self.tree.root / "absent")
        self.assertEqual(self.sensors(application.sample()), [])

    def test_the_json_snapshot_carries_the_list(self):
        self.tree.add("coretemp", {1: (55000, "Package id 0")})
        data = json.loads(self.app().snapshot_json())
        self.assertEqual(data["schema"], 1)
        self.assertEqual(self.sensors(data), [
            {"chip": "coretemp", "label": "Package id 0", "temp_c": 55.0, "kind": "cpu"}])

    def test_a_failing_reader_gives_an_empty_list_and_keeps_the_tick(self):
        self.tree.add("coretemp", {1: (55000, "Package id 0")})
        application = self.app()
        with mock.patch.object(hwmon, "temps", side_effect=RuntimeError("sensor read failed")):
            data = json.loads(application.snapshot_json())
        self.assertEqual(self.sensors(data), [])
        self.assertEqual(data["cpu"]["avg"], 55.0)
        self.assertEqual(data["sys"]["ram_percent"], 40)


class SleepingGraphicsChip(SensorCase):
    def test_an_awake_chip_is_read(self):
        """Control for the tests below: the reads of an awake chip are visible."""
        for status in ("active", "unsupported"):
            with self.subTest(status=status):
                self.setUp()
                chip = self.tree.add("amdgpu", {1: (48000, "edge")}, status=status)
                application = self.app()
                with opened_files() as seen:
                    snapshot = application.sample()
                self.assertEqual(self.rows(snapshot), [("amdgpu", "edge", 48.0, "gpu")])
                self.assertIn("temp1_input", temp_inputs_read(seen, chip))

    def test_a_sleeping_chip_is_not_read(self):
        for name in ("amdgpu", "nouveau"):
            for status in ("suspended", "suspending"):
                with self.subTest(chip=name, status=status):
                    self.setUp()
                    chip = self.tree.add(name, {1: (48000, "edge"), 2: (50000, "junction")},
                                         status=status)
                    self.tree.add("coretemp", {1: (55000, "Package id 0")})
                    with opened_files() as seen:
                        snapshot = self.app().sample()  # construction included
                    self.assertEqual(temp_inputs_read(seen, chip), [])
                    self.assertEqual(self.rows(snapshot),
                                     [("coretemp", "Package id 0", 55.0, "cpu")])

    def test_only_the_sleeping_one_of_two_cards_is_skipped(self):
        awake = self.tree.add("amdgpu", {1: (46000, "edge")}, status="active")
        asleep = self.tree.add("amdgpu", {1: (61000, "edge")}, status="suspended")
        application = self.app()
        with opened_files() as seen:
            snapshot = application.sample()
        self.assertEqual(self.rows(snapshot), [("amdgpu", "edge", 46.0, "gpu")])
        self.assertEqual(temp_inputs_read(seen, asleep), [])
        self.assertIn("temp1_input", temp_inputs_read(seen, awake))

    def test_the_state_is_checked_on_every_tick(self):
        chip = self.tree.add("amdgpu", {1: (48000, "edge")}, status="active")
        application = self.app()
        self.assertEqual(self.rows(application.sample()), [("amdgpu", "edge", 48.0, "gpu")])

        self.tree.set_status(chip, "suspended")
        with opened_files() as seen:
            snapshot = application.sample()
        self.assertEqual(temp_inputs_read(seen, chip), [])
        self.assertEqual(self.rows(snapshot), [])

        self.tree.set_status(chip, "active")
        (chip / "temp1_input").write_text("52000\n")
        self.assertEqual(self.rows(application.sample()), [("amdgpu", "edge", 52.0, "gpu")])


if __name__ == "__main__":
    unittest.main()
