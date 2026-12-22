"""Multi-vendor GPU discovery and reading tests using an isolated fake /sys tree.

Never touches real /sys, never loads NVML, never spawns nvidia-smi/supergfxctl,
and raises AssertionError if anything tries to wake a suspended dGPU.
"""

from __future__ import annotations

import glob as _glob_mod
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import gpu, gpu_clocks

_REAL_GLOB = _glob_mod.glob
_GUARDS = []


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


class AnyGpuTestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.clock = FakeClock()

        def fake_glob(pattern: str):
            self.assertTrue(pattern.startswith("/sys/"), pattern)
            return _REAL_GLOB(str(self.root) + pattern)

        watts = mock.Mock(read_watts=mock.Mock(return_value=1.2))
        self.rapl_cls = mock.Mock(return_value=watts)
        self.pci_names = {}

        def fake_pci_name(dev: Path):
            return self.pci_names.get(dev.name)

        for target, name, value in (
            (gpu.glob, "glob", fake_glob),
            (gpu, "time", self.clock),
            (gpu, "_run", lambda *a, **k: None),
            (gpu, "RaplReader", self.rapl_cls),
            (gpu, "_pci_name", fake_pci_name),
            (gpu.hwmon, "scan", lambda: {}),
            (gpu_clocks, "read_telemetry", mock.Mock(side_effect=OSError("no libnvidia-ml"))),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def make_pci(
        self,
        slot: str,
        vendor: str,
        klass: str = "0x030000",
        *,
        driver: str | None = None,
        runtime: str | None = None,
        boot_vga: str | None = None,
        name: str | None = None,
    ) -> Path:
        base = self.root / "sys/bus/pci/devices" / slot
        (base / "power").mkdir(parents=True, exist_ok=True)
        (base / "vendor").write_text(vendor + "\n")
        (base / "class").write_text(klass + "\n")
        if runtime is not None:
            (base / "power/runtime_status").write_text(runtime + "\n")
        if boot_vga is not None:
            (base / "boot_vga").write_text(boot_vga + "\n")
        if driver is not None:
            drv_dir = self.root / "sys/bus/pci/drivers" / driver
            drv_dir.mkdir(parents=True, exist_ok=True)
            drv_link = base / "driver"
            if not (drv_link.is_symlink() or drv_link.exists()):
                drv_link.symlink_to(drv_dir)
        if name is not None:
            self.pci_names[slot] = name
        return base

    def make_amd_hwmon(
        self,
        slot: str,
        hw_name: str,
        *,
        vram_total_mib: int | None = None,
        vram_used_mib: int | None = None,
        busy: int | None = None,
        edge_mc: int | None = None,
        junction_mc: int | None = None,
        power_uw: int | None = None,
        power_file: str = "power1_average",
        sclk_hz: int | None = None,
        mclk_hz: int | None = None,
        product_name: str | None = None,
        runtime: str | None = None,
        boot_vga: str | None = None,
        pci_name: str | None = None,
    ) -> tuple[Path, Path]:
        pci = self.make_pci(
            slot,
            "0x1002",
            driver="amdgpu",
            runtime=runtime,
            boot_vga=boot_vga,
            name=pci_name,
        )
        hw = pci / "hwmon" / hw_name
        hw.mkdir(parents=True, exist_ok=True)
        (hw / "name").write_text("amdgpu\n")
        (hw / "device").symlink_to(pci)
        if vram_total_mib is not None:
            (pci / "mem_info_vram_total").write_text(f"{vram_total_mib * 1048576}\n")
        if vram_used_mib is not None:
            (pci / "mem_info_vram_used").write_text(f"{vram_used_mib * 1048576}\n")
        if busy is not None:
            (pci / "gpu_busy_percent").write_text(f"{busy}\n")
        if product_name is not None:
            (pci / "product_name").write_text(f"{product_name}\n")
        if edge_mc is not None:
            (hw / "temp1_input").write_text(f"{edge_mc}\n")
            (hw / "temp1_label").write_text("edge\n")
        if junction_mc is not None:
            (hw / "temp2_input").write_text(f"{junction_mc}\n")
            (hw / "temp2_label").write_text("junction\n")
        if power_uw is not None:
            (hw / power_file).write_text(f"{power_uw}\n")
        if sclk_hz is not None:
            (hw / "freq1_input").write_text(f"{sclk_hz}\n")
        if mclk_hz is not None:
            (hw / "freq2_input").write_text(f"{mclk_hz}\n")
        return pci, hw

    def make_reader(self, chips=None, *, which=(), enabled=True):
        with mock.patch.object(gpu.shutil, "which", lambda n: n if n in which else None):
            return gpu.GpuReader(chips or {}, enabled=enabled)


class AmdIntegratedPlusNvidiaTests(AnyGpuTestCase):
    def test_awake_nvidia_reports_both_gpus(self):
        _, amd_hw = self.make_amd_hwmon(
            "0000:65:00.0",
            "hwmon3",
            vram_total_mib=512,
            vram_used_mib=256,
            busy=14,
            edge_mc=49000,
            junction_mc=54000,
            power_uw=6_500_000,
            product_name="AMD Radeon 780M",
        )
        self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="active")
        nv_data = {"name": "RTX 4060", "temp": 60, "util": 35, "power": 42.0}
        with mock.patch.object(gpu_clocks, "read_telemetry", return_value=nv_data):
            out = self.make_reader(chips={"amdgpu": [amd_hw]}).read()

        self.assertEqual(out["active"], {"vendor": "nvidia", **nv_data})
        self.assertIsNotNone(out["igpu"])
        self.assertEqual(out["igpu"]["vendor"], "amd")
        self.assertEqual(out["igpu"]["kind"], "integrated")
        self.assertEqual(out["igpu"]["name"], "AMD Radeon 780M")
        self.assertEqual(out["igpu"]["driver"], "amdgpu")
        self.assertEqual(out["igpu"]["pci_slot"], "0000:65:00.0")
        self.assertEqual(out["igpu"]["temp"], 49.0)
        self.assertEqual(out["igpu"]["hotspot"], 54.0)
        self.assertEqual(out["igpu"]["util"], 14)
        self.assertEqual(out["igpu"]["power"], 6.5)

    def test_sleeping_nvidia_keeps_amd_igpu_without_waking_dgpu(self):
        _, amd_hw = self.make_amd_hwmon(
            "0000:65:00.0",
            "hwmon3",
            vram_total_mib=512,
            busy=8,
            edge_mc=45000,
            pci_name="Phoenix1",
        )
        self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="suspended")
        with mock.patch.object(gpu_clocks, "read_telemetry", _forbid("nvml wake")), \
                mock.patch.object(gpu, "_run", _forbid("nvidia-smi wake")):
            out = self.make_reader(chips={"amdgpu": [amd_hw]}).read()

        self.assertIsNone(out["active"])
        self.assertIsNotNone(out["igpu"])
        self.assertEqual(out["igpu"]["vendor"], "amd")
        self.assertEqual(out["igpu"]["kind"], "integrated")
        self.assertEqual(out["igpu"]["name"], "Phoenix1")


class AmdDualGpuTests(AnyGpuTestCase):
    def test_splits_amd_igpu_and_dgpu_by_vram(self):
        _, igpu_hw = self.make_amd_hwmon(
            "0000:65:00.0",
            "hwmon3",
            vram_total_mib=512,
            vram_used_mib=128,
            busy=10,
            edge_mc=46000,
            product_name="AMD Radeon 680M",
            boot_vga="1",
        )
        _, dgpu_hw = self.make_amd_hwmon(
            "0000:03:00.0",
            "hwmon4",
            vram_total_mib=8192,
            vram_used_mib=2048,
            busy=75,
            edge_mc=68000,
            junction_mc=79000,
            power_uw=95_000_000,
            power_file="power1_input",
            sclk_hz=2_200_000_000,
            mclk_hz=1_125_000_000,
            product_name="AMD Radeon RX 7600S",
            runtime="active",
            boot_vga="0",
        )
        reader = self.make_reader(chips={"amdgpu": [igpu_hw, dgpu_hw]})
        out = reader.read()

        self.assertEqual(reader.amd, dgpu_hw)
        self.assertEqual(out["active"]["vendor"], "amd")
        self.assertEqual(out["active"]["kind"], "dedicated")
        self.assertEqual(out["active"]["name"], "AMD Radeon RX 7600S")
        self.assertEqual(out["active"]["vram_total"], 8192)
        self.assertEqual(out["active"]["hotspot"], 79.0)
        self.assertEqual(out["active"]["power"], 95.0)
        self.assertEqual(out["igpu"]["vendor"], "amd")
        self.assertEqual(out["igpu"]["kind"], "integrated")
        self.assertEqual(out["igpu"]["name"], "AMD Radeon 680M")
        self.assertEqual(out["igpu"]["vram_total"], 512)

    def test_suspended_amd_dgpu_returns_none_and_keeps_igpu(self):
        _, igpu_hw = self.make_amd_hwmon(
            "0000:65:00.0",
            "hwmon3",
            vram_total_mib=512,
            busy=6,
            product_name="AMD Radeon 680M",
        )
        _, dgpu_hw = self.make_amd_hwmon(
            "0000:03:00.0",
            "hwmon4",
            vram_total_mib=8192,
            busy=99,
            product_name="AMD Radeon RX 7600S",
            runtime="suspended",
        )
        out = self.make_reader(chips={"amdgpu": [igpu_hw, dgpu_hw]}).read()
        self.assertIsNone(out["active"])
        self.assertEqual(out["igpu"]["name"], "AMD Radeon 680M")


class AmdOnlyTests(AnyGpuTestCase):
    def test_amd_only_populates_active_and_leaves_igpu_none(self):
        _, hw = self.make_amd_hwmon(
            "0000:03:00.0",
            "hwmon5",
            vram_total_mib=16384,
            vram_used_mib=4096,
            busy=42,
            edge_mc=58000,
            power_uw=180_000_000,
            power_file="power1_input",
            product_name="AMD Radeon RX 7800 XT",
        )
        out = self.make_reader(chips={"amdgpu": [hw]}).read()
        self.assertIsNone(out["igpu"])
        self.assertEqual(out["active"]["vendor"], "amd")
        self.assertEqual(out["active"]["name"], "AMD Radeon RX 7800 XT")
        self.assertEqual(out["active"]["driver"], "amdgpu")
        self.assertEqual(out["active"]["pci_slot"], "0000:03:00.0")
        self.assertEqual(out["active"]["util"], 42)
        self.assertEqual(out["active"]["power"], 180.0)

    def test_amd_missing_sensors_and_unreadable_file_return_none(self):
        pci, hw = self.make_amd_hwmon(
            "0000:03:00.0",
            "hwmon5",
            vram_total_mib=None,
            edge_mc=None,
            busy=None,
        )
        blocked = pci / "gpu_busy_percent"
        blocked.write_text("50\n")
        real_read_text = Path.read_text

        def guarded_read(self_path, *args, **kwargs):
            if self_path.name == "gpu_busy_percent" and self_path.resolve() == blocked.resolve():
                raise PermissionError("permission denied")
            return real_read_text(self_path, *args, **kwargs)

        with mock.patch.object(Path, "read_text", guarded_read):
            out = self.make_reader(chips={"amdgpu": [hw]}).read()

        self.assertIsNone(out["active"]["util"])
        self.assertIsNone(out["active"]["temp"])
        self.assertIsNone(out["active"]["power"])
        self.assertIsNone(out["active"]["vram_used"])
        self.assertEqual(out["active"]["name"], "AMD GPU")

    def test_amd_hwmon_renumber_rescans(self):
        _, hw_old = self.make_amd_hwmon(
            "0000:03:00.0", "hwmon3", busy=11, product_name="RX 7600"
        )
        _, hw_new = self.make_amd_hwmon(
            "0000:03:00.0", "hwmon9", busy=33, product_name="RX 7600"
        )
        reader = self.make_reader(chips={"amdgpu": [hw_old]})
        (hw_old / "name").write_text("other\n")
        with mock.patch.object(gpu.hwmon, "scan", return_value={"amdgpu": [hw_new]}):
            out = reader.read()
        self.assertEqual(out["active"]["util"], 33)


class IntelXeTests(AnyGpuTestCase):
    def _make_xe_igpu(self, *, idle_ms: int = 1000, freq_mhz: int = 1450) -> tuple[Path, Path]:
        pci = self.make_pci(
            "0000:00:02.0",
            "0x8086",
            driver="xe",
            name="Intel Arc Graphics (Meteor Lake)",
        )
        gtidle = pci / "tile0/gt0/gtidle"
        freq = pci / "tile0/gt0/freq0"
        gtidle.mkdir(parents=True, exist_ok=True)
        freq.mkdir(parents=True, exist_ok=True)
        idle_file = gtidle / "idle_residency_ms"
        idle_file.write_text(f"{idle_ms}\n")
        (freq / "act_freq").write_text(f"{freq_mhz}\n")
        return pci, idle_file

    def test_xe_igpu_reads_idle_residency_and_act_freq(self):
        _, idle_file = self._make_xe_igpu(idle_ms=1000, freq_mhz=1450)
        reader = self.make_reader()
        first = reader.read()
        self.assertIsNone(first["igpu"]["util"])
        self.assertEqual(first["igpu"]["driver"], "xe")
        self.assertEqual(first["igpu"]["clock_mhz"], 1450)
        self.assertEqual(first["igpu"]["power"], 1.2)
        self.assertEqual(first["igpu"]["util_source"], "awake")
        self.assertIsNone(first["igpu"]["temp"])

        self.clock.advance(2.0)
        idle_file.write_text("2400\n")  # 1.4 s idle out of 2 s => 30% awake
        second = reader.read()
        self.assertEqual(second["igpu"]["util"], 30)

    def test_xe_backwards_clock_and_counter_reset_return_none(self):
        _, idle_file = self._make_xe_igpu(idle_ms=2000)
        reader = self.make_reader()
        reader.read()

        # Clock jumps backwards
        self.clock.advance(-1.0)
        idle_file.write_text("2500\n")
        self.assertIsNone(reader.read()["igpu"]["util"])

        # Counter resets downwards
        self.clock.advance(2.0)
        idle_file.write_text("10\n")
        self.assertIsNone(reader.read()["igpu"]["util"])

    def test_xe_clamps_awake_percent_between_0_and_100(self):
        _, idle_file = self._make_xe_igpu(idle_ms=1000)
        reader = self.make_reader()
        reader.read()

        self.clock.advance(1.0)
        idle_file.write_text("2500\n")  # ahead of monotonic clock
        self.assertEqual(reader.read()["igpu"]["util"], 0)

        self.clock.advance(1.0)
        self.assertEqual(reader.read()["igpu"]["util"], 100)


class IntelArcDedicatedTests(AnyGpuTestCase):
    def _make_arc(
        self,
        slot: str = "0000:03:00.0",
        *,
        driver: str = "xe",
        runtime: str = "active",
        vram_bytes: int | None = 8 * 1024 * 1024 * 1024,
        temp_mc: int | None = 57000,
        power_uw: int | None = 48_000_000,
    ) -> tuple[Path, Path]:
        pci = self.make_pci(
            slot,
            "0x8086",
            driver=driver,
            runtime=runtime,
            name="Intel Arc A750",
        )
        gtidle = pci / "tile0/gt0/gtidle"
        freq = pci / "tile0/gt0/freq0"
        gtidle.mkdir(parents=True, exist_ok=True)
        freq.mkdir(parents=True, exist_ok=True)
        idle_file = gtidle / "idle_residency_ms"
        idle_file.write_text("500\n")
        (freq / "act_freq").write_text("2050\n")
        if vram_bytes is not None:
            vram_dir = pci / "tile0/vram0"
            vram_dir.mkdir(parents=True, exist_ok=True)
            (vram_dir / "size").write_text(f"{vram_bytes}\n")
        if temp_mc is not None or power_uw is not None:
            hw = pci / "hwmon/hwmon6"
            hw.mkdir(parents=True, exist_ok=True)
            (hw / "name").write_text(f"{driver}\n")
            if temp_mc is not None:
                (hw / "temp1_input").write_text(f"{temp_mc}\n")
                (hw / "temp1_label").write_text("pkg\n")
            if power_uw is not None:
                (hw / "power1_input").write_text(f"{power_uw}\n")
        return pci, idle_file

    def test_intel_arc_standalone_uses_active_without_uncore_rapl(self):
        _, idle_file = self._make_arc()
        reader = self.make_reader()
        self.rapl_cls.assert_not_called()

        reader.read()
        self.clock.advance(2.0)
        idle_file.write_text("1500\n")  # 1.0 s idle / 2.0 s => 50% awake
        out = reader.read()

        self.assertIsNone(out["igpu"])
        act = out["active"]
        self.assertIsNotNone(act)
        self.assertEqual(act["vendor"], "intel")
        self.assertEqual(act["kind"], "dedicated")
        self.assertEqual(act["name"], "Intel Arc A750")
        self.assertEqual(act["driver"], "xe")
        self.assertEqual(act["pci_slot"], "0000:03:00.0")
        self.assertFalse(act["shared_memory"])
        self.assertEqual(act["util"], 50)
        self.assertEqual(act["clock_mhz"], 2050)
        self.assertEqual(act["temp"], 57.0)
        self.assertEqual(act["power"], 48.0)
        self.assertEqual(act["vram_total"], 8192)
        self.assertIsNone(act["vram_used"])

    def test_intel_igpu_plus_arc_dgpu_reports_both(self):
        igpu = self.make_pci("0000:00:02.0", "0x8086", driver="i915", name="Intel UHD 770")
        (igpu / "drm/card0").mkdir(parents=True, exist_ok=True)
        self._make_arc("0000:03:00.0", driver="xe")
        out = self.make_reader().read()

        self.assertEqual(out["igpu"]["name"], "Intel UHD 770")
        self.assertEqual(out["igpu"]["kind"], "integrated")
        self.assertEqual(out["active"]["name"], "Intel Arc A750")
        self.assertEqual(out["active"]["kind"], "dedicated")

    def test_suspended_intel_arc_returns_active_none(self):
        self._make_arc("0000:03:00.0", runtime="suspended")
        out = self.make_reader().read()
        self.assertIsNone(out["active"])
        self.assertIsNone(out["igpu"])


class SleepAndNameTests(AnyGpuTestCase):
    def test_sleeping_intel_integrated_chip_is_not_read(self):
        igpu = self.make_pci("0000:00:02.0", "0x8086", driver="i915", runtime="active")
        rc6 = igpu / "drm/card0/gt/gt0/rc6_residency_ms"
        rc6.parent.mkdir(parents=True)
        rc6.write_text("1000\n")
        (igpu / "drm/card0/gt_act_freq_mhz").write_text("1550\n")
        reader = self.make_reader()
        awake = reader.read()["igpu"]
        (igpu / "power/runtime_status").write_text("suspended\n")
        self.clock.advance(1.0)
        with mock.patch.object(gpu.hwmon, "read_int", _forbid("a read that wakes the chip")):
            asleep = reader.read()["igpu"]
        self.assertEqual(asleep.keys(), awake.keys())
        self.assertEqual((asleep["util"], asleep["clock_mhz"]), (None, None))
        (igpu / "power/runtime_status").write_text("active\n")
        rc6.write_text("1001\n")
        self.clock.advance(1.0)
        self.assertIsNone(reader.read()["igpu"]["util"])  # no share across the sleep

    def test_lone_amd_card_stays_dedicated_when_an_intel_chip_and_an_arc_are_present(self):
        self.make_pci("0000:00:02.0", "0x8086", driver="i915")
        self.make_pci("0000:04:00.0", "0x8086", driver="xe")
        _, hw = self.make_amd_hwmon("0000:03:00.0", "hwmon3", busy=42)
        out = self.make_reader(chips={"amdgpu": [hw]}).read()
        self.assertEqual((out["igpu"]["vendor"], out["active"]["vendor"]), ("intel", "amd"))

    def test_a_machine_with_an_nvidia_card_gets_no_dgpu_key(self):
        self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="suspended")
        self.make_pci("0000:03:00.0", "0x8086", driver="xe", runtime="suspended")
        self.assertNotIn("dgpu", self.make_reader().read())

    def test_arc_next_to_nvidia_with_no_other_chip_takes_the_first_slot(self):
        nvidia = self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="active")
        arc = self.make_pci("0000:03:00.0", "0x8086", driver="xe", runtime="active")
        with mock.patch.object(gpu_clocks, "read_telemetry", lambda: {"name": "RTX 4060"}):
            reader = self.make_reader()
            out = reader.read()
            self.assertEqual((out["igpu"]["vendor"], out["igpu"]["kind"]), ("intel", "dedicated"))
            self.assertEqual(out["active"]["vendor"], "nvidia")
            (nvidia / "power/runtime_status").write_text("suspended\n")
            out = reader.read()
            self.assertEqual(out["igpu"]["vendor"], "intel")
            self.assertIsNone(out["active"])
            (nvidia / "power/runtime_status").write_text("active\n")
            (arc / "power/runtime_status").write_text("suspended\n")
            out = reader.read()
        self.assertEqual((out["igpu"]["vendor"], out["igpu"]["state"]), ("intel", "suspended"))
        self.assertEqual(out["active"]["vendor"], "nvidia")

    def test_arc_next_to_nvidia_leaves_the_first_slot_to_an_amd_integrated_chip(self):
        self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="suspended")
        self.make_pci("0000:03:00.0", "0x8086", driver="xe", runtime="active")
        _, hw = self.make_amd_hwmon("0000:65:00.0", "hwmon3", busy=5)
        self.assertEqual(self.make_reader(chips={"amdgpu": [hw]}).read()["igpu"]["vendor"], "amd")

    def test_a_sleeping_amd_card_does_not_hide_an_awake_arc(self):
        self.make_pci("0000:00:02.0", "0x8086", driver="i915")
        self.make_pci("0000:04:00.0", "0x8086", driver="xe", runtime="active")
        _, hw = self.make_amd_hwmon("0000:03:00.0", "hwmon3", busy=42, runtime="suspended")
        out = self.make_reader(chips={"amdgpu": [hw]}).read()
        self.assertEqual(out["active"]["vendor"], "intel")
        self.assertNotIn("dgpu", out)

    def test_amd_name_is_looked_up_once_and_kept_while_asleep(self):
        pci, hw = self.make_amd_hwmon("0000:03:00.0", "hwmon3", busy=1)
        lookup = mock.Mock(return_value="Radeon RX 7600")
        with mock.patch.object(gpu, "_pci_name", lookup):
            reader = self.make_reader(chips={"amdgpu": [hw]})
            reader.read()
            reader.read()
            (pci / "power").mkdir(exist_ok=True)
            (pci / "power/runtime_status").write_text("suspended\n")
            out = reader.read()
        self.assertEqual(lookup.call_count, 1)
        self.assertIsNone(out["active"])
        self.assertEqual(out["dgpu"], {"vendor": "amd", "state": "suspended", "name": "Radeon RX 7600",
                                       "driver": "amdgpu", "pci_slot": "0000:03:00.0"})


class NvidiaOnlyAndNoGpuTests(AnyGpuTestCase):
    def test_nvidia_only_awake_and_sleeping(self):
        pci = self.make_pci("0000:01:00.0", "0x10de", driver="nvidia", runtime="active")
        nv = {"name": "RTX 4080", "temp": 52, "util": 12, "power": 28.0}
        with mock.patch.object(gpu_clocks, "read_telemetry", return_value=nv):
            reader = self.make_reader()
            awake = reader.read()
        self.assertEqual(awake["active"], {"vendor": "nvidia", **nv})
        self.assertIsNone(awake["igpu"])

        (pci / "power/runtime_status").write_text("suspended\n")
        with mock.patch.object(gpu_clocks, "read_telemetry", _forbid("nvml wake")):
            asleep = reader.read()
        self.assertIsNone(asleep["active"])
        self.assertIsNone(asleep["igpu"])

    def test_no_gpu_returns_none_for_both(self):
        out = self.make_reader().read()
        self.assertIsNone(out["active"])
        self.assertIsNone(out["igpu"])


if __name__ == "__main__":
    unittest.main()
