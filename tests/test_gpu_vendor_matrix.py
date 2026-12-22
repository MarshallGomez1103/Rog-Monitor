"""Acceptance matrix for any graphics card: Intel, AMD and NVIDIA, alone or together.

Fake /sys trees only: no real card, no NVML, no nvidia-smi or supergfxctl.

The interface these tests fix, in what `GpuReader.read()` returns:

- `active` stays the dedicated (or only AMD) card with readings, and None while it sleeps.
- `dgpu` exists only while an AMD or Intel card that is not integrated is asleep:
  {"vendor": "amd" | "intel", "state": "suspended", ...}. Other identity fields are
  optional and readings are absent or None. It is the only way a snapshot can tell a
  sleeping card from a missing one. A sleeping NVIDIA card is already told by
  `info.reason_code`, so machines with an NVIDIA card get no new key.
- A sleeping integrated AMD chip next to another card stays in `igpu` without readings.

"Never opened or read" means: of a sleeping card only the files the kernel answers from
memory are opened (identity, runtime_status, boot_vga, total video memory).
"""

from __future__ import annotations

import glob as _glob_mod
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import gpu, gpu_clocks

_REAL_GLOB = _glob_mod.glob
_GUARDS = []
_OPENED: list[str] | None = None

SAFE_WHILE_ASLEEP = {
    "vendor", "device", "class", "revision", "subsystem_vendor", "subsystem_device", "uevent",
    "boot_vga", "runtime_status", "name", "product_name", "mem_info_vram_total",
}
READINGS = ("util", "temp", "power", "clock_mhz", "vram_used")


def _audit(event, args):
    if _OPENED is not None and event == "open" and isinstance(args[0], (str, bytes, os.PathLike)):
        _OPENED.append(os.fsdecode(args[0]))


sys.addaudithook(_audit)  # cannot be removed; it records only while _OPENED is a list


def _forbid(name: str):
    def _boom(*_args, **_kwargs):
        raise AssertionError(f"{name} must not be called here")
    return _boom


def setUpModule():
    for target, name in (
        (gpu_clocks, "_load_nvml"),
        (gpu.subprocess, "run"),
        (gpu.subprocess, "Popen"),
    ):
        patcher = mock.patch.object(target, name, _forbid(f"{name} real"))
        patcher.start()
        _GUARDS.append(patcher)


def tearDownModule():
    while _GUARDS:
        _GUARDS.pop().stop()


class FakeClock:
    def __init__(self, start: float = 1000.0):
        self.now = start

    def monotonic(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class MatrixCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.clock = FakeClock()
        self.names: dict[str, str] = {}
        self.amd_chips: list[Path] = []

        def fake_glob(pattern: str):
            self.assertTrue(pattern.startswith("/sys/"), pattern)
            return _REAL_GLOB(str(self.root) + pattern)

        for target, name, value in (
            (gpu.glob, "glob", fake_glob),
            (gpu, "time", self.clock),
            (gpu, "_run", lambda *a, **k: None),
            (gpu, "RaplReader", mock.Mock(return_value=mock.Mock(read_watts=mock.Mock(return_value=1.2)))),
            (gpu, "_pci_name", lambda dev: self.names.get(dev.name)),
            (gpu.hwmon, "scan", lambda: {"amdgpu": list(self.amd_chips)}),
            (gpu_clocks, "read_telemetry", mock.Mock(side_effect=OSError("no libnvidia-ml"))),
            (gpu.shutil, "which", lambda name: None),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    # -- fake cards -------------------------------------------------------

    def pci(self, slot: str, vendor: str, driver: str, *, runtime="active", name=None) -> Path:
        base = self.root / "sys/bus/pci/devices" / slot
        (base / "power").mkdir(parents=True)
        (base / "vendor").write_text(vendor + "\n")
        (base / "class").write_text("0x030000\n")
        (base / "power/runtime_status").write_text(runtime + "\n")
        drv = self.root / "sys/bus/pci/drivers" / driver
        drv.mkdir(parents=True, exist_ok=True)
        (base / "driver").symlink_to(drv)
        if name:
            self.names[slot] = name
        return base

    @staticmethod
    def files(base: Path, values: dict) -> None:
        for rel, value in values.items():
            (base / rel).parent.mkdir(parents=True, exist_ok=True)
            (base / rel).write_text(f"{value}\n")

    @staticmethod
    def runtime(base: Path, status: str) -> None:
        (base / "power/runtime_status").write_text(status + "\n")

    def amd(self, slot: str, *, vram_mib=8192, boot_vga=0, sensors=True, runtime="active") -> Path:
        base = self.pci(slot, "0x1002", "amdgpu", runtime=runtime, name=f"AMD {slot}")
        hw = base / "hwmon" / f"hwmon{len(self.amd_chips) + 3}"
        self.files(hw, {"name": "amdgpu"})
        (hw / "device").symlink_to(base)
        self.files(base, {"boot_vga": boot_vga, "mem_info_vram_total": vram_mib * 1048576})
        if sensors:
            self.files(base, {"gpu_busy_percent": 40, "mem_info_vram_used": 256 * 1048576})
            self.files(hw, {"temp1_input": 50000, "temp1_label": "edge", "power1_average": 30_000_000,
                            "freq1_input": 1_500_000_000, "freq2_input": 1_000_000_000})
        self.amd_chips.append(hw)
        return base

    def arc(self, slot="0000:03:00.0", *, sensors=True, runtime="active") -> Path:
        base = self.pci(slot, "0x8086", "xe", runtime=runtime, name="Intel Arc A750")
        if sensors:
            self.files(base, {"tile0/gt0/gtidle/idle_residency_ms": 500, "tile0/gt0/freq0/act_freq": 2050,
                              "tile0/vram0/size": 8192 * 1048576, "hwmon/hwmon9/name": "xe",
                              "hwmon/hwmon9/temp1_input": 57000, "hwmon/hwmon9/temp1_label": "pkg",
                              "hwmon/hwmon9/power1_input": 48_000_000})
        return base

    def intel_igpu(self) -> Path:
        base = self.pci("0000:00:02.0", "0x8086", "i915", name="Raptor Lake-S UHD Graphics")
        self.files(base, {"drm/card1/gt/gt0/rc6_residency_ms": 1000, "drm/card1/gt_act_freq_mhz": 1550})
        return base

    def nvidia(self, runtime="active") -> Path:
        return self.pci("0000:01:00.0", "0x10de", "nvidia", runtime=runtime)

    # -- reading ----------------------------------------------------------

    def reader(self):
        return gpu.GpuReader({"amdgpu": list(self.amd_chips)} if self.amd_chips else {})

    def sensors_opened(self, card: Path) -> tuple[list[str], dict]:
        """Build the reader and tick it twice; return what was opened inside `card` beyond identity."""
        global _OPENED
        _OPENED = []
        try:
            reader = self.reader()
            reader.read()
            self.clock.advance(1.0)
            out = reader.read()
        finally:
            opened, _OPENED = _OPENED, None
        inside = os.path.realpath(card) + os.sep
        return sorted({
            real[len(inside):] for real in map(os.path.realpath, opened)
            if real.startswith(inside) and os.path.basename(real) not in SAFE_WHILE_ASLEEP
        }), out


class IntelPlusNvidiaUnchangedTests(MatrixCase):
    IGPU = {
        "vendor": "intel", "kind": "integrated", "name": "Raptor Lake-S UHD Graphics",
        "driver": "i915", "pci_slot": "0000:00:02.0", "shared_memory": True, "temp": None,
        "util": None, "util_source": "awake", "clock_mhz": 1550, "power": 1.2,
    }
    TOP = {"mode": None, "pending": None, "pending_action": None, "supported": []}
    NV = {"name": "RTX 4060", "temp": 58, "util": 3, "power": 3.5, "vram_used": 82, "vram_total": 8188}

    def test_awake_output_keeps_its_exact_keys_and_values(self):
        igpu = self.intel_igpu()
        self.nvidia()
        with mock.patch.object(gpu_clocks, "read_telemetry", lambda: dict(self.NV)):
            reader = self.reader()
            first = reader.read()
            self.clock.advance(2.0)
            self.files(igpu, {"drm/card1/gt/gt0/rc6_residency_ms": 2500})
            second = reader.read()
        active = {"vendor": "nvidia", **self.NV}
        self.assertEqual(first, {**self.TOP, "active": active, "igpu": self.IGPU})
        self.assertEqual(second, {**self.TOP, "active": active, "igpu": {**self.IGPU, "util": 25}})

    def test_sleeping_nvidia_is_untouched_and_adds_no_key(self):
        self.intel_igpu()
        card = self.nvidia(runtime="suspended")
        with mock.patch.object(gpu_clocks, "read_telemetry", _forbid("read_telemetry")):
            opened, out = self.sensors_opened(card)
        self.assertEqual(opened, [])
        self.assertEqual(out, {**self.TOP, "active": None, "igpu": {**self.IGPU, "util": 100}})


class SleepingCardIsNeverReadTests(MatrixCase):
    def check(self, card: Path) -> None:
        for status in ("suspended", "suspending"):
            self.runtime(card, status)
            opened, _ = self.sensors_opened(card)
            self.assertEqual(opened, [], f"files opened while {status}")

    def test_amd_alone(self):
        self.check(self.amd("0000:03:00.0"))

    def test_amd_dedicated_next_to_amd_integrated(self):
        self.amd("0000:65:00.0", vram_mib=512, boot_vga=1)
        self.check(self.amd("0000:03:00.0"))

    def test_amd_integrated_next_to_nvidia(self):
        card = self.amd("0000:65:00.0", vram_mib=512, boot_vga=1)
        self.nvidia(runtime="suspended")
        self.check(card)

    def test_arc_alone(self):
        self.check(self.arc())

    def test_arc_next_to_intel_integrated(self):
        self.intel_igpu()
        self.check(self.arc())

    def test_the_guard_sees_the_sensors_of_an_awake_card(self):
        amd = self.amd("0000:65:00.0")
        opened, _ = self.sensors_opened(amd)
        self.assertIn("gpu_busy_percent", opened)
        self.amd_chips.clear()
        arc = self.arc()
        opened, _ = self.sensors_opened(arc)
        self.assertIn("tile0/gt0/freq0/act_freq", opened)


class SleepingCardIsStillListedTests(MatrixCase):
    def assert_asleep(self, out: dict, vendor: str) -> None:
        self.assertIsNone(out["active"])
        self.assertIsNotNone(out.get("dgpu"), "a sleeping card must still be reported")
        self.assertEqual((out["dgpu"]["vendor"], out["dgpu"]["state"]), (vendor, "suspended"))
        self.assertEqual({k: out["dgpu"].get(k) for k in READINGS}, dict.fromkeys(READINGS))

    def test_amd_alone(self):
        self.amd("0000:03:00.0", runtime="suspended")
        out = self.reader().read()
        self.assertIsNone(out["igpu"])
        self.assert_asleep(out, "amd")

    def test_arc_alone(self):
        self.arc(runtime="suspending")
        out = self.reader().read()
        self.assertIsNone(out["igpu"])
        self.assert_asleep(out, "intel")

    def test_amd_integrated_plus_amd_dedicated(self):
        self.amd("0000:65:00.0", vram_mib=512, boot_vga=1)
        self.amd("0000:03:00.0", runtime="suspended")
        out = self.reader().read()
        self.assertEqual((out["igpu"]["vendor"], out["igpu"]["kind"]), ("amd", "integrated"))
        self.assert_asleep(out, "amd")

    def test_intel_integrated_plus_amd_dedicated(self):
        self.intel_igpu()
        self.amd("0000:03:00.0", runtime="suspended")
        out = self.reader().read()
        self.assertEqual(out["igpu"]["vendor"], "intel")
        self.assert_asleep(out, "amd")

    def test_intel_integrated_plus_arc(self):
        self.intel_igpu()
        self.arc(runtime="suspended")
        out = self.reader().read()
        self.assertEqual(out["igpu"]["vendor"], "intel")
        self.assert_asleep(out, "intel")

    def test_it_returns_to_active_when_it_wakes(self):
        card = self.amd("0000:03:00.0", runtime="suspended")
        reader = self.reader()
        self.assert_asleep(reader.read(), "amd")
        self.runtime(card, "active")
        out = reader.read()
        self.assertEqual((out["active"]["vendor"], out["active"]["util"]), ("amd", 40))
        self.assertIsNone(out.get("dgpu"))

    def test_sleeping_amd_integrated_next_to_nvidia_stays_listed_without_readings(self):
        self.amd("0000:65:00.0", vram_mib=512, boot_vga=1, runtime="suspended")
        self.nvidia()
        with mock.patch.object(gpu_clocks, "read_telemetry", lambda: {"name": "RTX 4060"}):
            out = self.reader().read()
        self.assertIsNotNone(out["igpu"])
        self.assertEqual((out["igpu"]["vendor"], out["igpu"]["kind"]), ("amd", "integrated"))
        self.assertEqual({k: out["igpu"].get(k) for k in READINGS}, dict.fromkeys(READINGS))

    def test_no_card_at_all_reports_none(self):
        out = self.reader().read()
        self.assertEqual((out["active"], out["igpu"], out.get("dgpu")), (None, None, None))


class AmdIntegratedPlusArcTests(MatrixCase):
    def test_both_chips_are_reported(self):
        self.amd("0000:65:00.0", vram_mib=512, boot_vga=1)
        self.arc()
        out = self.reader().read()
        self.assertIsNotNone(out["igpu"], "the AMD integrated chip is missing")
        self.assertEqual((out["igpu"]["vendor"], out["igpu"]["kind"]), ("amd", "integrated"))
        self.assertEqual((out["active"]["vendor"], out["active"]["kind"]), ("intel", "dedicated"))
        self.assertIsNone(out.get("dgpu"))

    def test_sleeping_arc_leaves_the_integrated_one_and_is_listed(self):
        self.amd("0000:65:00.0", vram_mib=512, boot_vga=1)
        self.arc(runtime="suspended")
        out = self.reader().read()
        self.assertIsNone(out["active"])
        self.assertIsNotNone(out["igpu"], "the AMD integrated chip is missing")
        self.assertEqual(out["igpu"]["vendor"], "amd")
        self.assertIsNotNone(out.get("dgpu"), "the sleeping Arc is missing")
        self.assertEqual((out["dgpu"]["vendor"], out["dgpu"]["state"]), ("intel", "suspended"))


class NoSourceIsNullTests(MatrixCase):
    def test_amd_without_sensors(self):
        self.amd("0000:03:00.0", sensors=False)
        active = self.reader().read()["active"]
        keys = (*READINGS, "vram_clock_mhz")
        self.assertEqual({k: active[k] for k in keys}, dict.fromkeys(keys))

    def test_arc_without_sensors(self):
        self.arc(sensors=False)
        reader = self.reader()
        reader.read()
        self.clock.advance(1.0)
        active = reader.read()["active"]
        keys = (*READINGS, "vram_total")
        self.assertEqual({k: active[k] for k in keys}, dict.fromkeys(keys))


if __name__ == "__main__":
    unittest.main()
