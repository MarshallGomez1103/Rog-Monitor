"""What the two graphics pages can say about each card, read from a fake machine.

The machine is the hybrid laptop layout (Intel integrated + NVIDIA). Every file, command and
NVML call is fake: no real card is read or woken.

`python tests/test_v5_gpu_facts.py --dump` prints what the readers really produce for that
machine; `desktop/test/v5-gpu-facts.test.js` draws the pages with exactly that.
"""
from __future__ import annotations

import contextlib
import ctypes
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import cpu, gpu, gpu_apis, gpu_clocks, gpu_info, history_store

IGPU, DGPU = "0000:00:02.0", "0000:01:00.0"

VULKAN = """Devices:
========
GPU0:
\tapiVersion         = 1.4.318
\tdriverVersion      = 26.3.2
\tvendorID           = 0x8086
\tdeviceID           = 0xa788
\tdeviceType         = PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU
\tdeviceName         = Intel(R) UHD Graphics (RPL-S)
GPU1:
\tapiVersion         = 1.4.312
\tdriverVersion      = 620.85.2.0
\tvendorID           = 0x10de
\tdeviceID           = 0x28e0
\tdeviceType         = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU
\tdeviceName         = NVIDIA GeForce RTX 4060 Laptop GPU
"""

EGL = """Wayland platform:
EGL vendor string: Mesa Project
OpenGL core profile vendor: Intel
OpenGL core profile renderer: Mesa Intel(R) UHD Graphics (RPL-S)
OpenGL core profile version: 4.6 (Core Profile) Mesa 26.3.2

Surfaceless platform:
OpenGL core profile vendor: Mesa
OpenGL core profile renderer: llvmpipe (LLVM 23.1.6, 256 bits)
OpenGL core profile version: 4.5 (Core Profile) Mesa 26.3.2

Device platform:
Device #0:
OpenGL core profile vendor: NVIDIA Corporation
OpenGL core profile renderer: NVIDIA GeForce RTX 4060 Laptop GPU/PCIe/SSE2
OpenGL core profile version: 4.6.0 NVIDIA 620.85.02
"""

NV_LIVE = {"name": "NVIDIA GeForce RTX 4060 Laptop GPU", "temp": 63.0, "util": 2.0, "power": 5.33,
           "vram_used": 79.0, "vram_total": 8188.0, "clock_mhz": 210.0, "vram_clock_mhz": 405.0}
NVML_INFO = {"driver": "620.85.02", "cuda": "13.5", "util_overall": 2, "encoder": 0, "decoder": 0,
             "pcie_gen": 1, "pcie_gen_max": 4, "pcie_width": 8, "pcie_width_max": 8,
             "vram_total_mib": 8188.0, "vram_used_mib": 79.0, "vbios": "95.07.31.00.4E",
             "arch": "Ada Lovelace", "pstate": "P8", "fan_percent": None,
             "clock_max_mhz": 3105, "vram_clock_max_mhz": 8001, "power_max_w": 140.0}


class Machine:
    """A fake /sys, /proc and /dev under one temporary folder."""

    def __init__(self, test: unittest.TestCase):
        tmp = tempfile.TemporaryDirectory()
        test.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.now = 1000.0
        self.commands: list[list[str]] = []
        names = {IGPU: "Raptor Lake-S UHD Graphics", DGPU: "AD107M [GeForce RTX 4060 Max-Q / Mobile]"}
        for target, name, value in (
            (gpu, "time", self),
            (gpu, "_run", lambda *a, **k: None),
            (gpu, "_pci_name", lambda dev: names.get(dev.name)),
            (gpu.shutil, "which", lambda name: None),
            (gpu, "RaplReader", mock.Mock(return_value=mock.Mock(read_watts=mock.Mock(return_value=8.4)))),
            (gpu_clocks, "read_telemetry", lambda: dict(NV_LIVE)),
            (gpu_apis, "_ioctl", self.ioctl),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            test.addCleanup(patcher.stop)
        env = mock.patch.dict(os.environ, {"ROG_SYSFS_ROOT": str(self.root)})
        env.start()
        test.addCleanup(env.stop)

        igpu = self.card(IGPU, "0x8086", "0xa788", "i915")
        self.write(igpu / "drm/card1", {"gt_act_freq_mhz": 1550, "gt_RP0_freq_mhz": 1550,
                                        "gt/gt0/rc6_residency_ms": 1000})
        (igpu / "drm/renderD128").mkdir()
        self.card(DGPU, "0x10de", "0x28e0", "nvidia")
        self.write(self.root / "sys/module/nvidia", {"version": "620.85.02"})
        self.write(self.root / "dev/dri", {"renderD128": ""})

    def monotonic(self) -> float:
        return self.now

    @staticmethod
    def write(base: Path, values: dict) -> None:
        for rel, value in values.items():
            (base / rel).parent.mkdir(parents=True, exist_ok=True)
            (base / rel).write_text(f"{value}\n")

    def card(self, slot, vendor, device, driver) -> Path:
        base = self.root / "sys/bus/pci/devices" / slot
        self.write(base, {"vendor": vendor, "device": device, "class": "0x030000", "power_state": "D0",
                          "power/runtime_status": "active", "power/control": "auto"})
        drv = self.root / "sys/bus/pci/drivers" / driver
        drv.mkdir(parents=True, exist_ok=True)
        (base / "driver").symlink_to(drv)
        return base

    def sleep_dgpu(self) -> None:
        self.write(self.root / "sys/bus/pci/devices" / DGPU,
                   {"power/runtime_status": "suspended", "power_state": "D3cold"})

    def client(self, pid, fd, client_id, *, pdev=IGPU, kib=0, render=0, video=0) -> None:
        """One open graphics file of one of the person's programs."""
        proc = self.root / "proc" / str(pid)
        (proc / "fd").mkdir(parents=True, exist_ok=True)
        link = proc / "fd" / str(fd)
        if not link.is_symlink():
            link.symlink_to("/dev/dri/renderD128")
        self.write(proc / "fdinfo", {str(fd): "\n".join((
            "drm-driver:\ti915", f"drm-pdev:\t{pdev}", f"drm-client-id:\t{client_id}",
            f"drm-resident-system0:\t{kib} KiB", f"drm-engine-render:\t{render} ns",
            f"drm-engine-video:\t{video} ns", "drm-engine-capacity-video:\t2"))})

    def ioctl(self, fd, request, buffer):
        if request != 0xC0106446:  # DRM_IOCTL_I915_GETPARAM
            raise OSError("unknown request")
        param, pointer = struct.unpack("iP", buffer)
        if param != 34:  # I915_PARAM_EU_TOTAL
            raise OSError("unknown parameter")
        ctypes.c_int.from_address(pointer).value = 32
        return 0

    def run(self, argv, **kwargs):
        self.commands.append([Path(argv[0]).name, *argv[1:]])
        out = VULKAN if argv[0].endswith("vulkaninfo") else EGL
        return subprocess.CompletedProcess(argv, 0, stdout=out, stderr="")

    def versions(self) -> dict:
        return gpu_apis.card_versions(gpu.display_cards(), cache_path=self.root / "cache/gpu-apis.json",
                                      runner=self.run, which=lambda name: "/fake/bin/" + name)

    def info(self, nvml=None) -> dict:
        return gpu_info.GpuInfoReader(nvml_reader=lambda allowed: dict(nvml or NVML_INFO),
                                      clock=lambda: self.now).read()

    def busy_igpu(self) -> gpu.GpuReader:
        """Two ticks, 1 s apart: 300 ms of 3D and 500 ms of video (two video engines)."""
        def programs(render, video):
            self.client(4321, 5, 7, kib=300 * 1024, render=render, video=video)
            self.client(4321, 6, 7, kib=300 * 1024, render=render, video=video)  # same client twice
            self.client(5555, 3, 9, kib=112 * 1024)
            self.client(6666, 3, 1, pdev=DGPU, kib=900 * 1024)  # the other card
        programs(1_000_000_000, 0)
        reader = gpu.GpuReader({})
        reader.read()
        self.now += 1.0
        programs(1_300_000_000, 1_000_000_000)
        return reader

    def history(self) -> Path:
        """Three minutes of the real history store: two under load, one idle."""
        path = self.root / "data/history.sqlite"
        store = history_store.HistoryStore(path=path)
        start = 1_700_000_040
        for minute, util in enumerate((90.0, 45.0, 3.0)):
            values = history_store.tick_values({}, {"util": util}, {}, None, None)
            store.add(values, now=start + 60 * minute)
        store.close()
        return path

    def reply(self) -> dict:
        """What `get-gpu-apis` really answers: the command itself, on the fake machine."""
        output = io.StringIO()
        nvml = mock.patch.object(gpu_info, "_read_nvml_info", lambda allowed: dict(NVML_INFO))
        with nvml, mock.patch.object(gpu_info.subprocess, "run", self.run), \
                mock.patch.object(gpu_info.shutil, "which", lambda name: "/fake/bin/" + name), \
                mock.patch.object(gpu_apis, "CACHE_FILE", self.root / "cache/gpu-apis.json"), \
                mock.patch.object(gpu_apis, "HISTORY_FILE", self.history()), \
                contextlib.redirect_stdout(output):
            gpu_info.main(["--json", "--apis"])
        return json.loads(output.getvalue())

    def cpu_block(self) -> dict:
        hw = self.root / "sys/class/hwmon/hwmon5"
        self.write(hw, {"name": "coretemp", "temp1_label": "Package id 0", "temp1_input": 71000})
        self.write(self.root / "stat", {"cpu": "cpu  1 0 1 1 0 0 0 0"})
        return cpu.CpuReader({"coretemp": [hw]}, stat_path=str(self.root / "stat")).read()


def dump() -> dict:
    """Snapshots and replies for the page test, built by the readers themselves."""
    case = unittest.TestCase()
    try:
        machine = Machine(case)
        reader = machine.busy_igpu()
        live = reader.read()
        live["info"] = machine.info()
        out = {"live": {"gpu": live, "cpu": {"package": machine.cpu_block()["package"]}},
               "facts": machine.reply()}
        out["desktop_info"] = machine.info({**NVML_INFO, "fan_percent": 37})
        machine.sleep_dgpu()
        asleep = reader.read()
        asleep["info"] = machine.info()
        out["asleep"] = {"gpu": asleep, "cpu": out["live"]["cpu"]}
        return out
    finally:
        case.doCleanups()


class GpuFactsTests(unittest.TestCase):
    def setUp(self):
        self.machine = Machine(self)

    def test_integrated_card_adds_up_memory_and_engines_of_the_persons_programs(self):
        igpu = self.machine.busy_igpu().read()["igpu"]
        self.assertEqual(igpu["shared_used_mib"], 412)
        self.assertEqual(igpu["engine_3d"], 30)
        self.assertEqual(igpu["engine_video"], 50)

    def test_integrated_card_reports_maximum_clock_power_state_and_execution_units(self):
        igpu = gpu.GpuReader({}).read()["igpu"]
        self.assertEqual(igpu["max_clock_mhz"], 1550)
        self.assertEqual(igpu["power_state"], "D0")
        self.assertEqual(igpu["runtime_control"], "auto")
        self.assertEqual(igpu["execution_units"], 32)
        self.assertIsNone(igpu["temp"])

    def test_dedicated_card_reports_its_specifications(self):
        info = self.machine.info()
        read = {key: info[key]["value"] for key in
                ("vbios", "arch", "pstate", "fan_percent", "clock_max_mhz", "vram_clock_max_mhz", "power_max_w")}
        self.assertEqual(read, {"vbios": "95.07.31.00.4E", "arch": "Ada Lovelace", "pstate": "P8",
                                "fan_percent": None, "clock_max_mhz": 3105, "vram_clock_max_mhz": 8001,
                                "power_max_w": 140.0})
        self.assertEqual(info["pci"], {"pci_slot": DGPU, "power_state": "D0", "runtime_control": "auto"})

    def test_each_card_gets_its_own_versions_and_they_are_read_once_per_driver(self):
        cards = self.machine.versions()
        self.assertEqual((cards[IGPU]["vulkan"], cards[IGPU]["opengl"], cards[IGPU]["arch"]),
                         ("1.4.318", "4.6", "Raptor Lake-S"))
        self.assertEqual((cards[DGPU]["vulkan"], cards[DGPU]["opengl"], cards[DGPU]["arch"]),
                         ("1.4.312", "4.6", "AD107M"))
        self.assertEqual(self.machine.commands, [["vulkaninfo", "--summary"], ["eglinfo", "-B"]])
        self.assertEqual(self.machine.versions(), cards)
        self.assertEqual(len(self.machine.commands), 2)
        self.machine.write(self.machine.root / "sys/module/nvidia", {"version": "621.00"})
        self.machine.versions()
        self.assertEqual(len(self.machine.commands), 4)

    def test_a_sleeping_dedicated_card_is_never_woken(self):
        self.machine.sleep_dgpu()
        cards = self.machine.versions()
        self.assertEqual(self.machine.commands, [])
        self.assertIsNone(cards[DGPU]["vulkan"])
        self.assertEqual((cards[DGPU]["vulkan_reason"], cards[DGPU]["opengl_reason"]), ("asleep", "asleep"))
        info = gpu_info.GpuInfoReader(nvml_reader=mock.Mock(side_effect=AssertionError("NVML woke it"))).read()
        self.assertEqual(info["pci"], {"pci_slot": DGPU, "power_state": "D3cold", "runtime_control": "auto"})

    def test_the_command_answers_versions_and_hours_under_load(self):
        reply = self.machine.reply()
        self.assertEqual(reply["cards"][DGPU]["vulkan"], "1.4.312")
        self.assertEqual(reply["load"]["minutes"], 2)


if __name__ == "__main__":
    if "--dump" in sys.argv:
        print(json.dumps(dump()))
    else:
        unittest.main()
