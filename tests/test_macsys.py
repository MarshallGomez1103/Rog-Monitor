"""Simulated macOS TUI: the macsys.py readers with a fake API.

Runs on any system. The test against the real libSystem/IOKit is in
tests/test_macsys_live.py and only runs on macOS (CI job macos-latest).
"""

import copy
import ctypes
import io
import json
import os
import plistlib
import struct
import subprocess
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from rich.console import Console

from rog_monitor import app, cli, config, macsys, ui
from rog_monitor.i18n import STRINGS, Translator

try:
    from tests.test_app_orchestration import FakeConfig
except ImportError:  # unittest discover -s tests
    from test_app_orchestration import FakeConfig

GB = 1024 ** 3
PAGE = 16384  # Apple Silicon


def ifmsg(flags: int, ifi_type: int, ibytes: int, obytes: int, mtype=macsys.RTM_IFINFO2) -> bytes:
    """A 160-byte if_msghdr2 (32-byte header + 128-byte if_data64)."""
    head = macsys._IFM_HDR.pack(160, 5, mtype, 0, flags, 1, 0, 0, 0, 0)
    data = bytearray(128)
    data[0] = ifi_type
    struct.pack_into("<QQ", data, 64, ibytes, obytes)
    return head + bytes(data)


def addr_msg() -> bytes:
    """An interleaved RTM_NEWADDR (0x0c) that has to be skipped."""
    return struct.pack("<HBB", 20, 5, 0x0C) + bytes(16)


BATTERY_AS = [{  # MacBook Air M2 plugged in and charging (ioreg -a, Apple Silicon)
    "BatteryInstalled": True, "CurrentCapacity": 76, "MaxCapacity": 100,
    "AppleRawCurrentCapacity": 3420, "AppleRawMaxCapacity": 4500, "DesignCapacity": 5000,
    "Voltage": 12500, "Amperage": 1500, "InstantAmperage": 1600, "IsCharging": True,
    "ExternalConnected": True, "FullyCharged": False, "CycleCount": 123,
    "Temperature": 3050,
}]
BATTERY_INTEL_DISCHARGING = [{  # Intel MacBook Pro: capacities in mAh, negative amperage
    "CurrentCapacity": 3000, "MaxCapacity": 6000, "DesignCapacity": 6600,
    "Voltage": 11400, "Amperage": (1 << 64) - 1000, "IsCharging": False,
    "ExternalConnected": False, "FullyCharged": False, "CycleCount": 480,
}]
GPU_AS = [{
    "IOClass": "AGXAcceleratorG14G", "model": "Apple M2", "gpu-core-count": 10,
    "PerformanceStatistics": {"Device Utilization %": 37, "Renderer Utilization %": 30,
                              "In use system memory": 512 * 1048576},
}]
GPU_INTEL_AMD = [
    {"IOClass": "IntelAccelerator", "PerformanceStatistics": {"Device Utilization %": 5}},
    {"IOClass": "AMDRadeonX6000_AMDNavi14GraphicsAccelerator", "model": b"AMD Radeon Pro 5500M\0",
     "PerformanceStatistics": {"Device Utilization %": 61, "Temperature(C)": 66,
                               "vramUsedBytes": 1024 * 1048576}},
]
PS_OUT = """    0  12.5      0 kernel_task
  101   3.0  40960 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
  500  50.0 204800 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  200   0.0   2048 /usr/sbin/idle-daemon
garbage
"""


def mount(path, device, fstype="apfs", flags=macsys.MNT_LOCAL, total=500e9, free=200e9):
    return {"mount": path, "device": device, "fstype": fstype, "flags": flags,
            "total": int(total), "free": int(free)}


class FakeMacApi:
    """Same interface as macsys.MacApi, with counters that advance on every call."""

    def __init__(self):
        self.tick = 0
        self.fail = set()
        self.battery = copy.deepcopy(BATTERY_AS)
        self.gpu = copy.deepcopy(GPU_AS)
        self.ps_rows = macsys.parse_ps(PS_OUT)
        self.sysctls = {
            "machdep.cpu.brand_string": "Apple M2", "hw.model": "Mac14,2",
            "hw.packages": 1, "hw.physicalcpu": 8, "hw.logicalcpu": 8, "hw.nperflevels": 2,
            "hw.perflevel0.physicalcpu": 4, "hw.perflevel1.physicalcpu": 4,
        }

    def _maybe_fail(self, name):
        if name in self.fail:
            raise OSError(name)

    def sysctl_str(self, name):
        v = self.sysctls.get(name)
        return v if isinstance(v, str) else None

    def sysctl_int(self, name):
        v = self.sysctls.get(name)
        return v if isinstance(v, int) else None

    def cpu_ticks(self):
        self._maybe_fail("cpu_ticks")
        t = self.tick
        # core 0: 50 % busy; core 1: 10 % (per call: 100 ticks)
        return [(30 * t, 20 * t, 50 * t, 0), (5 * t, 5 * t, 90 * t, 0)]

    def memory(self):
        self._maybe_fail("memory")
        pages = GB // PAGE
        # 16 GiB: apps 6 GiB (7 - 1 purgeable), wired 2, compressed 1 -> 9 GiB used
        return {"total": 16 * GB, "page_size": PAGE, "free": 1 * pages, "active": 5 * pages,
                "inactive": 4 * pages, "wired": 2 * pages, "speculative": 0,
                "purgeable": 1 * pages, "compressed": 1 * pages, "internal": 7 * pages,
                "external": 3 * pages}

    def swap(self):
        return 2 * GB, GB // 2

    def boot_time(self):
        return 1_700_000_000.0

    def net_bytes(self):
        t = self.tick
        return 1_000_000 * t, 250_000 * t  # 8 Mbit/s and 2 Mbit/s with 1 s between reads

    def mounts(self):
        return [
            mount("/", "/dev/disk3s1s1", total=994e9, free=400e9),
            mount("/System/Volumes/Data", "/dev/disk3s5",
                  flags=macsys.MNT_LOCAL | macsys.MNT_DONTBROWSE, total=994e9, free=400e9),
            mount("/System/Volumes/VM", "/dev/disk3s6",
                  flags=macsys.MNT_LOCAL | macsys.MNT_DONTBROWSE, total=994e9, free=400e9),
            mount("/dev", "devfs", fstype="devfs", total=0, free=0),
            mount("/Volumes/Backup", "/dev/disk5s1", fstype="exfat", total=2000e9, free=1500e9),
            mount("/Volumes/USB", "/dev/disk6s1", fstype="msdos", total=2e9, free=1e9),
            mount("/Volumes/NAS", "//nas/share", fstype="smbfs", flags=0, total=8000e9),
        ]

    def pids(self):
        return [1, 0, 300, 400, 101, 500]  # real libproc never returns 0; it is ignored anyway

    def process_name(self, pid):
        return {300: "python3", 400: "Terminal", 1: "launchd"}.get(pid, "")

    def process_stats(self, pid):
        t = self.tick
        return {300: (2_000_000_000 * t, 3 * GB),  # 2 s of CPU per tick
                400: (0, 100 * 1048576)}.get(pid)  # 1, 101 and 500: another user's

    def ps(self):
        return list(self.ps_rows)

    def ioreg(self, cls):
        return {"AppleSmartBattery": self.battery, "IOAccelerator": self.gpu}.get(cls, [])


class Parsers(unittest.TestCase):
    def test_sizes_match_macos(self):
        self.assertEqual(ctypes.sizeof(macsys._VmStats64), 152)
        self.assertEqual(macsys.HOST_VM_INFO64_COUNT, 38)
        self.assertEqual(ctypes.sizeof(macsys._ProcTaskInfo), 96)
        self.assertEqual(ctypes.sizeof(macsys._Statfs64), 2168)
        self.assertEqual(macsys._IFM_HDR.size, 32)

    def test_network_only_ethernet_and_wifi_without_loopback(self):
        buf = (ifmsg(0x8863, macsys.IFT_ETHER, 1000, 500)              # en0
               + addr_msg()
               + ifmsg(0x8049 | macsys.IFF_LOOPBACK, 0x18, 9999, 9999)  # lo0
               + ifmsg(0x8051, 0x01, 7777, 7777)                        # utun0 (VPN)
               + ifmsg(0x8863, macsys.IFT_ETHER, 2 ** 40, 3))           # en1, > 4 GiB
        self.assertEqual(macsys.parse_iflist2(buf), (1000 + 2 ** 40, 503))

    def test_network_truncated_or_garbage_buffer_does_not_break(self):
        good = ifmsg(0x8863, macsys.IFT_ETHER, 10, 20)
        self.assertEqual(macsys.parse_iflist2(good[:100]), (0, 0))
        self.assertEqual(macsys.parse_iflist2(b"\0\0\0\0" + good), (0, 0))  # msglen 0: stops
        self.assertEqual(macsys.parse_iflist2(b""), (0, 0))

    def test_ioreg_plist(self):
        raw = plistlib.dumps(BATTERY_AS)
        self.assertEqual(macsys.parse_ioreg(raw)[0]["CycleCount"], 123)
        self.assertEqual(macsys.parse_ioreg(plistlib.dumps({"a": 1})), [{"a": 1}])
        for bad in (None, b"", b"not xml", plistlib.dumps("text")):
            self.assertEqual(macsys.parse_ioreg(bad), [])

    def test_ps(self):
        rows = macsys.parse_ps(PS_OUT)
        self.assertEqual(rows[0], (0, "kernel_task", 12.5, 0))
        self.assertEqual(rows[2], (500, "Google Chrome", 50.0, 204800))  # name with a space
        self.assertEqual(len(rows), 4)  # "garbage" dropped
        self.assertEqual(macsys.parse_ps("  7 0,5 10 /bin/zsh")[0][2], 0.5)  # decimal comma
        self.assertEqual(macsys.parse_ps("bad 1.0 10 /bin/zsh"), [])  # non-numeric pid/pcpu/rss

    def test_busy_pct_with_counter_wraparound(self):
        prev = (0xFFFFFFF0, 0, 0xFFFFFF00, 0)
        now = (0x10, 0, 0x60, 0)  # user +32, idle +352
        self.assertAlmostEqual(macsys._busy_pct(prev, now), 32 / 384 * 100)
        self.assertIsNone(macsys._busy_pct(None, now))
        self.assertIsNone(macsys._busy_pct(now, now))


class Readers(unittest.TestCase):
    def setUp(self):
        self.api = FakeMacApi()

    def test_cpu_total_and_per_core_usage_without_temperatures(self):
        r = macsys.MacCpuReader(self.api)
        self.api.tick += 1
        out = r.read()
        self.assertEqual([c["usage"] for c in out["core_grid"]], [50, 10])
        self.assertEqual(out["usage"], 30.0)
        self.assertEqual(out["model"], "Apple M2")
        self.assertEqual((out["avg"], out["package"], out["freq_ghz"]), (None, None, None))
        self.assertEqual(out["cores"], [])
        self.assertEqual(set(out), set(app._cpu_unavailable()))

    def test_cpu_intel_publishes_frequency(self):
        self.api.sysctls.update({"machdep.cpu.brand_string": "Intel(R) Core(TM) i9-9880H",
                                 "hw.cpufrequency": 2_300_000_000})
        out = macsys.MacCpuReader(self.api).read()
        self.assertEqual(out["freq_ghz"], 2.3)
        self.assertEqual(out["core_grid"][0]["ghz"], 2.3)

    def test_cpu_returns_none_not_zeros_when_the_api_fails(self):
        self.api.fail.add("cpu_ticks")
        out = macsys.MacCpuReader(self.api).read()
        self.assertIsNone(out["usage"])
        self.assertEqual(out["core_grid"], [])

    def test_cpu_info_from_sysctl(self):
        info = macsys.MacCpuInfoReader(self.api).read()
        self.assertEqual((info["physical_cores"], info["performance_cores"],
                          info["efficiency_cores"]), (8, 4, 4))
        self.assertEqual(info["source"]["performance_cores"], "sysctl:hw.perflevel0.physicalcpu")
        self.assertIsNone(info["max_ghz"])
        info["source"]["model"] = "x"  # independent copies
        self.assertEqual(macsys.MacCpuInfoReader(self.api).read()["source"]["model"],
                         "sysctl:machdep.cpu.brand_string")

    def test_sys_ram_swap_red_discos_uptime(self):
        clock = iter([0.0, 1.0])
        sysr = macsys.MacSysReader(self.api, clock=lambda: next(clock))
        self.api.tick += 1
        with mock.patch.object(macsys.time, "time", return_value=1_700_007_200.0):
            out = sysr.read()
        self.assertEqual(out["ram_total_gb"], 16.0)
        self.assertEqual((out["ram_used_gb"], out["ram_percent"]), (9.0, 56))
        self.assertEqual(out["ram_cached_gb"], 4.0)
        self.assertEqual((out["swap_total_gb"], out["swap_used_gb"], out["swap_percent"]),
                         (2.0, 0.5, 25))
        self.assertAlmostEqual(out["rx_mbps"], 8.0)
        self.assertAlmostEqual(out["tx_mbps"], 2.0)
        # "/" (whole APFS container) first; no Data/VM (nobrowse), devfs, small USB or network
        self.assertEqual([d["mount"] for d in out["disks"]], ["/", "/Volumes/Backup"])
        self.assertTrue(out["disks"][0]["system"])
        self.assertEqual(out["disks"][0]["percent"], 60)
        self.assertEqual((out["disks"][1]["label"], out["disks"][1]["fstype"]), ("Backup", "exfat"))
        self.assertEqual(out["uptime_h"], 2.0)
        self.assertEqual(len(out["load"]), 3)
        self.assertEqual(out["dmi"], {"board_vendor": "Apple", "board_name": "Mac14,2",
                                      "bios_version": None, "product_name": "Mac14,2"})
        self.assertEqual(set(out), set(app._sys_unavailable()))

    def test_sys_counts_the_processes(self):
        self.api.pids = lambda: [1, 300, 400]
        self.assertEqual(macsys.MacSysReader(self.api).read()["processes"], 3)
        for broken in (mock.Mock(side_effect=OSError("libproc")), mock.Mock(return_value=[])):
            self.api.pids = broken
            out = macsys.MacSysReader(self.api).read()
            broken.assert_called_once_with()
            self.assertIsNone(out["processes"])  # unknown, never 0

    def test_sys_without_memory_or_swap_is_none(self):
        self.api.fail.add("memory")
        self.api.swap = mock.Mock(side_effect=OSError("vm.swapusage"))
        out = macsys.MacSysReader(self.api).read()
        self.assertIsNone(out["ram_total_gb"])
        self.assertIsNone(out["swap_percent"])

    def test_sys_without_swap_files(self):
        self.api.swap = lambda: (0, 0)
        out = macsys.MacSysReader(self.api).read()
        self.assertEqual(out["swap_total_gb"], 0.0)
        self.assertIsNone(out["swap_percent"])

    def test_sys_net_none_recovery_and_loadavg_error(self):
        net_seq = iter([None, None, (100, 200), (1100, 700)])
        self.api.net_bytes = lambda: next(net_seq)
        clock = iter([0.0, 1.0, 2.0, 3.0])
        sysr = macsys.MacSysReader(self.api, clock=lambda: next(clock))
        with mock.patch.object(macsys.os, "getloadavg", side_effect=OSError("no loadavg")):
            first = sysr.read()  # cur is None
        self.assertEqual((first["rx_mbps"], first["tx_mbps"], first["load"]), (None, None, None))
        second = sysr.read()  # _net_last was None -> seeds baseline
        self.assertEqual((second["rx_mbps"], second["tx_mbps"]), (None, None))
        third = sysr.read()  # normal delta over 1 s
        self.assertAlmostEqual(third["rx_mbps"], 0.008)
        self.assertAlmostEqual(third["tx_mbps"], 0.004)

    def test_battery_apple_silicon_charging(self):
        out = macsys.MacBatteryReader(self.api).read()
        self.assertEqual((out["capacity"], out["status"], out["on_ac"]), (76, "Charging", True))
        self.assertEqual(out["watts"], 20.0)  # 12.5 V * 1.6 A (InstantAmperage)
        self.assertEqual(out["cycle_count"], 123)
        self.assertEqual(out["health_percent"], 90)
        self.assertEqual((out["energy_full_wh"], out["energy_full_design_wh"],
                          out["energy_now_wh"]), (56.2, 62.5, 42.8))
        self.assertIsNone(out["charge_limit"])

    def test_battery_intel_discharging_and_negative_amperage(self):
        out = macsys.battery_from_ioreg(BATTERY_INTEL_DISCHARGING)
        self.assertEqual((out["capacity"], out["status"], out["on_ac"]), (50, "Discharging", False))
        self.assertEqual(out["watts"], 11.4)
        self.assertEqual(out["health_percent"], 91)
        self.assertEqual(out["energy_now_wh"], 34.2)

    def test_battery_full_paused_and_no_battery(self):
        full = dict(BATTERY_AS[0], IsCharging=False, FullyCharged=True, CurrentCapacity=100)
        self.assertEqual(macsys.battery_from_ioreg([full])["status"], "Full")
        held = dict(BATTERY_AS[0], IsCharging=False, CurrentCapacity=80)
        self.assertEqual(macsys.battery_from_ioreg([held])["status"], "Not charging")
        self.assertIsNone(macsys.battery_from_ioreg([]))  # Mac mini / iMac / Mac Studio
        self.assertIsNone(macsys.battery_from_ioreg([{"BatteryInstalled": False}]))
        weird = macsys.battery_from_ioreg([{"CurrentCapacity": "x", "Voltage": None}])
        self.assertEqual((weird["capacity"], weird["watts"], weird["status"]), (None, None, None))

    def test_gpu_apple_silicon(self):
        out = macsys.MacGpuReader(self.api).read()
        self.assertEqual(out["mode"], None)
        self.assertEqual(out["supported"], [])
        act = out["active"]
        self.assertEqual((act["vendor"], act["name"], act["util"]),
                         ("apple", "Apple M2 (10 cores)", 37.0))
        self.assertEqual((act["temp"], act["power"], act["vram_used"], act["vram_total"]),
                         (None, None, 512, None))

    def test_gpu_intel_with_amd_prefers_the_discrete_one(self):
        act = macsys.gpu_from_ioreg(GPU_INTEL_AMD)
        self.assertEqual((act["vendor"], act["name"], act["util"], act["temp"], act["vram_used"]),
                         ("amd", "AMD Radeon Pro 5500M", 61.0, 66.0, 1024))

    def test_gpu_without_model_uses_the_chip_and_without_data_is_none(self):
        rows = [{"IOClass": "AGXAcceleratorG13X",
                 "PerformanceStatistics": {"Device Utilization %": 3}}]
        self.assertEqual(macsys.gpu_from_ioreg(rows, "Apple M1 Pro")["name"], "Apple M1 Pro GPU")
        self.assertIsNone(macsys.gpu_from_ioreg([{"IOClass": "AGXAccelerator"}]))
        self.assertIsNone(macsys._gpu_vendor("UnknownAccelerator"))
        gpu_reader = macsys.MacGpuReader(self.api, enabled=False)
        self.assertIsNone(gpu_reader.invalidate())
        self.assertIsNone(gpu_reader.read()["active"])
        vram = macsys.MacGpuReader.vram_processes({"vendor": "apple"})
        self.assertEqual((vram["available"], vram["reason_code"], vram["vendor"]),
                         (False, "no_nvidia", "apple"))

    def test_own_processes_from_libproc_and_others_from_ps(self):
        clock = iter([0.0, 1.0])
        p = macsys.MacProcReader(self.api, clock=lambda: next(clock))
        p._ps.refresh_now()  # the real ps runs in the background; here it is already read
        first = p.read()
        self.assertNotIn("python3", [r["name"] for r in first])  # no baseline yet
        self.api.tick += 1
        rows = p.read(top=10)
        ncpu = os.cpu_count() or 1
        by_name = {r["name"]: r for r in rows}
        self.assertAlmostEqual(by_name["python3"]["cpu_core"], 200.0, delta=0.2)
        self.assertAlmostEqual(by_name["python3"]["cpu"], 200.0 / ncpu, delta=0.2)
        self.assertEqual(by_name["kernel_task"]["cpu_core"], 12.5)  # pid 0, only from ps
        self.assertEqual(by_name["Google Chrome"]["mem_mb"], 200)
        self.assertIn("WindowServer", by_name)
        self.assertNotIn("Terminal", by_name)  # 0 % without include_idle
        self.assertNotIn("idle-daemon", by_name)  # pid 200 does not exist for libproc
        self.assertEqual(p.top_memory(1)[0], {"pid": 300, "name": "python3", "mem_mb": 3072})
        self.assertEqual(p.by_core(), {})

    def test_name_is_only_requested_for_new_pids(self):
        calls = []
        orig = self.api.process_name
        self.api.process_name = lambda pid: calls.append(pid) or orig(pid)
        p = macsys.MacProcReader(self.api)
        p.read()
        first = len(calls)
        p.read()
        self.assertEqual(len(calls), first)  # same pids: no new calls
        self.assertEqual(p.names[300], "python3")

    def test_processes_without_libproc_use_only_ps(self):
        self.api.pids = mock.Mock(side_effect=OSError("proc_listallpids"))
        p = macsys.MacProcReader(self.api)
        p._ps.refresh_now()
        names_active = [r["name"] for r in p.read(top=10, include_idle=False)]
        self.assertNotIn("idle-daemon", names_active)  # pcpu == 0 skipped
        names = [r["name"] for r in p.read(top=10, include_idle=True)]
        self.assertEqual(set(names), {"kernel_task", "WindowServer", "Google Chrome", "idle-daemon"})

    def test_fans_and_watts_not_exposed(self):
        fans = macsys.MacFanReader()
        self.assertEqual(fans.read("performance"), [])
        self.assertIsNone(fans.persist_max())
        self.assertFalse(macsys.MacPowerReader().available)
        self.assertIsNone(macsys.MacPowerReader().read_watts())
        self.assertEqual(set(macsys.MacFanReader.meta()), set(app._fan_meta_unavailable()))


class SimulatedMacTui(unittest.TestCase):
    """Full app with IS_MAC=True and the fake API: sample(), the TUI at several sizes
    and the backend JSON. It must not start processes or read /sys."""

    def make_app(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        patches = [
            mock.patch.object(app, "IS_WINDOWS", False),
            mock.patch.object(app, "IS_MAC", True),
            mock.patch.object(macsys, "MacApi", FakeMacApi),
            mock.patch.object(app, "Config", lambda: FakeConfig(**dict(copy.deepcopy(config.DEFAULTS), lang="es", notifications=False))),
            mock.patch.object(app, "ERROR_LOG", Path(tmp.name) / "error.log"),
            mock.patch.object(app, "GpuInfoReader", lambda enabled=True: mock.Mock(read=dict)),
            mock.patch("subprocess.run", side_effect=AssertionError("proceso externo")),
            mock.patch("subprocess.Popen", side_effect=AssertionError("proceso externo")),
            # no Linux interfaces on macOS
            mock.patch.object(app, "asus_profile", side_effect=AssertionError("asus_profile")),
            mock.patch.object(app, "ppd_profile", side_effect=AssertionError("ppd_profile")),
            mock.patch.object(app, "read_fps", side_effect=AssertionError("read_fps")),
            mock.patch.object(app.hwmon, "scan", side_effect=AssertionError("hwmon")),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        return app.App(types.SimpleNamespace(theme=None, lang="es", interval=None, no_gpu=False))

    def render(self, state, t, width, height):
        console = Console(file=io.StringIO(), width=width, height=height, color_system=None)
        console.print(ui.build(state, t, width, height))
        return console.file.getvalue()

    def test_sample_and_tui(self):
        a = self.make_app()
        self.assertIsInstance(a.cpu, macsys.MacCpuReader)
        a.procs._ps.refresh_now()
        a.sample()
        a.cpu.api.tick += 1
        state = a.sample()
        self.assertEqual(state["os"], "macos")
        self.assertFalse(app.ERROR_LOG.exists(),
                         app.ERROR_LOG.read_text() if app.ERROR_LOG.exists() else "")
        for key in ("asus_profile", "ppd_profile", "platform_profile", "fps", "provenance"):
            self.assertIsNone(state[key], key)
        self.assertFalse(state["rapl_available"])
        self.assertEqual(state["fans"], [])
        self.assertEqual(state["battery"]["capacity"], 76)
        self.assertEqual(state["gpu"]["active"]["util"], 37.0)
        self.assertEqual(state["cpu"]["usage"], 30.0)
        na_mac = Translator("es")("na_sensor_mac")
        for w, h in ((60, 20), (100, 30), (160, 50)):
            out = self.render(state, a.t, w, h)
            self.assertIn("ROG MONITOR", out)
            self.assertNotIn("None", out)
            self.assertNotIn("supergfxd", out)  # no GPU mode row on macOS
            self.assertNotIn("LibreHardwareMonitor", out)
        out = self.render(state, a.t, 160, 50)
        self.assertIn("Apple M2", out)
        self.assertIn(na_mac, out)  # temperatures/watts: honest reason
        self.assertNotIn("enable-cpu-power.sh", out)

    def test_p_and_g_keys_run_nothing_on_macos(self):
        a = self.make_app()
        state = a.sample()
        for key in ("p", "g"):
            self.assertTrue(a.handle_key(key, state))
            self.assertEqual(a.message, Translator("es")("unsupported_os"))

    def test_detail_views_do_not_break(self):
        a = self.make_app()
        state = a.sample()
        for key in ("i", "u", "s", "l", "h", "v"):
            a.handle_key(key, state)
            state.update(detail_view=a.detail_view, help_visible=a.help_visible,
                         events_visible=a.events_visible, drivers=None,
                         long_history=state.get("long_history"))
            self.assertIn("ROG MONITOR", self.render(state, a.t, 120, 40))
            a.handle_key(key, state)

    def test_backend_json_follows_the_contract(self):
        a = self.make_app()
        data = json.loads(a.snapshot_json())
        self.assertNotIn("os", data)  # TUI-only field, not part of the schema 1 contract
        self.assertEqual(data["schema"], 1)
        self.assertEqual(data["sys"]["dmi"]["product_name"], "Mac14,2")
        self.assertEqual(data["procs_vram"]["reason_code"], "no_nvidia")


class Cli(unittest.TestCase):
    def test_desktop_on_macos_explains_and_exits_with_2(self):
        err = io.StringIO()
        with mock.patch.object(cli, "IS_MAC", True), mock.patch.object(cli, "IS_WINDOWS", False), \
                mock.patch("sys.stderr", err), \
                mock.patch("subprocess.Popen", side_effect=AssertionError("Popen")):
            self.assertEqual(cli.main(["--desktop"]), 2)
        self.assertIn("python3 -m rog_monitor", err.getvalue())

    def test_procs_all_uses_libproc_and_ps(self):
        out = io.StringIO()
        with mock.patch.object(cli, "IS_MAC", True), mock.patch.object(cli, "IS_WINDOWS", False), \
                mock.patch.object(macsys, "MacApi", FakeMacApi), \
                mock.patch("time.sleep"), mock.patch("sys.stdout", out):
            self.assertEqual(cli.main(["--procs-all"]), 0)
        data = json.loads(out.getvalue())
        self.assertEqual(data["count"], len(data["procs"]))
        self.assertIn("Terminal", [r["name"] for r in data["procs"]])  # include_idle


class _FakeU32(ctypes.c_uint32):
    @classmethod
    def in_dll(cls, _dll, _name):
        return cls(7)


class _StubFunc:
    def __init__(self, fn):
        self._fn = fn

    def __call__(self, *args):
        return self._fn(*args)


class _FakeLib:
    """Minimal fake libSystem.B.dylib for exercising MacApi on non-macOS hosts."""

    def __init__(self, has_getfsstat=True, x86_64=False):
        self.sysctls = {}
        self.timebase = (125, 3)
        self.host_port = 11
        self.proc_info_kr = 0
        self.vm_stats_kr = 0
        self.net_buf = b""
        self.net_fail_call = 0
        self._net_calls = 0
        self.fs_entries = []
        self.fs_fail_call = 0
        self._fs_calls = 0
        self.pid_list = []
        self.pid_fail_call = 0
        self._pid_calls = 0
        self.proc_names = {}
        self.proc_stats = {}
        self.deallocated = []
        self._cpu_backing = None
        for attr in ("sysctlbyname", "sysctl", "mach_host_self", "host_processor_info",
                     "host_statistics64", "vm_deallocate", "proc_listallpids",
                     "proc_pidinfo", "proc_name", "mach_timebase_info"):
            setattr(self, attr, _StubFunc(getattr(self, f"_fn_{attr}")))
        if has_getfsstat:
            fs_name = "getfsstat$INODE64" if x86_64 else "getfsstat"
            setattr(self, fs_name, _StubFunc(self._fn_getfsstat))

    def _fn_mach_host_self(self):
        return self.host_port

    def _fn_mach_timebase_info(self, tb_ref):
        tb_ref._obj.numer, tb_ref._obj.denom = self.timebase
        return 0

    def _fn_sysctlbyname(self, key, buf, size_ref, _newp, _newlen):
        val = self.sysctls.get(key.decode())
        if val is None:
            return -1
        if isinstance(val, tuple) and val[0] == "fail_second":
            if buf is None:
                size_ref._obj.value = 4
                return 0
            return -1
        if buf is None:
            size_ref._obj.value = len(val)
            return 0
        ctypes.memmove(buf, val, len(val))
        size_ref._obj.value = len(val)
        return 0

    def _fn_sysctl(self, _mib, _miblen, buf, size_ref, _newp, _newlen):
        self._net_calls += 1
        if self._net_calls == self.net_fail_call:
            return -1
        if buf is None:
            size_ref._obj.value = len(self.net_buf)
            return 0
        ctypes.memmove(buf, self.net_buf, len(self.net_buf))
        size_ref._obj.value = len(self.net_buf)
        return 0

    def _fn_host_processor_info(self, _host, _flavor, count_ref, info_ref, info_count_ref):
        if self.proc_info_kr != 0:
            return self.proc_info_kr
        vals = [10, 20, 70, 0, 5, 15, 80, 0]
        self._cpu_backing = (_FakeU32 * len(vals))(*vals)
        ptr = ctypes.cast(self._cpu_backing, ctypes.POINTER(_FakeU32))
        ctypes.memmove(ctypes.byref(info_ref._obj), ctypes.byref(ptr), ctypes.sizeof(ctypes.c_void_p))
        count_ref._obj.value = 2
        info_count_ref._obj.value = len(vals)
        return 0

    def _fn_vm_deallocate(self, task, addr, size):
        self.deallocated.append((task, addr, size))
        return 0

    def _fn_host_statistics64(self, _host, _flavor, st_ref, _cnt_ref):
        if self.vm_stats_kr != 0:
            return self.vm_stats_kr
        st = st_ref._obj
        st.free_count, st.active_count, st.inactive_count = 10, 20, 30
        st.wire_count, st.speculative_count, st.purgeable_count = 40, 5, 6
        st.compressor_page_count, st.internal_page_count, st.external_page_count = 7, 50, 25
        return 0

    def _fn_getfsstat(self, buf, _bufsize, _flags):
        self._fs_calls += 1
        if self._fs_calls == self.fs_fail_call:
            return 0
        if buf is None:
            return len(self.fs_entries)
        for i, entry in enumerate(self.fs_entries):
            buf[i] = entry
        return len(self.fs_entries)

    def _fn_proc_listallpids(self, buf, _bufsize):
        self._pid_calls += 1
        if self._pid_calls == self.pid_fail_call:
            return 0
        if buf is None:
            return len(self.pid_list)
        for i, pid in enumerate(self.pid_list):
            buf[i] = pid
        return len(self.pid_list)

    def _fn_proc_name(self, pid, buf, _size):
        raw = self.proc_names.get(pid, b"")
        if raw:
            ctypes.memmove(buf, raw, len(raw))
        return len(raw)

    def _fn_proc_pidinfo(self, pid, _flavor, _arg, buf_ref, size):
        stats = self.proc_stats.get(pid)
        if stats is None:
            return 0
        user_t, sys_t, rss = stats
        info = buf_ref._obj
        info.pti_total_user = user_t
        info.pti_total_system = sys_t
        info.pti_resident_size = rss
        return size


class MacApiCalls(unittest.TestCase):
    def make_api(self, lib=None, machine="arm64"):
        lib = lib or _FakeLib()
        with mock.patch.object(macsys.ctypes, "CDLL", return_value=lib), \
                mock.patch.object(macsys, "_u32", _FakeU32), \
                mock.patch.object(macsys.platform, "machine", return_value=machine):
            return macsys.MacApi(), lib

    def test_init_variants_and_sysctl(self):
        api, lib = self.make_api(machine="arm64")
        self.assertEqual((api.task, api.host), (7, 11))
        self.assertAlmostEqual(api.ns_per_tick, 125 / 3)
        lib.sysctls.update({
            "i32": struct.pack("<i", 42),
            "i64": struct.pack("<q", 16 * GB),
            "badlen": b"ab",
            "str": b"Apple M2\0junk",
            "empty": b"",
            "fail2": ("fail_second",),
        })
        self.assertEqual(api.sysctl_int("i32"), 42)
        self.assertEqual(api.sysctl_int("i64"), 16 * GB)
        self.assertIsNone(api.sysctl_int("badlen"))
        self.assertIsNone(api.sysctl_int("missing"))
        self.assertIsNone(api.sysctl("fail2"))
        self.assertEqual(api.sysctl_str("str"), "Apple M2")
        self.assertIsNone(api.sysctl_str("empty"))

        x86_lib = _FakeLib(x86_64=True)
        x86_lib.timebase = (0, 0)
        x86_api, _ = self.make_api(x86_lib, machine="x86_64")
        self.assertEqual(x86_api.ns_per_tick, 1.0)
        self.assertIsNotNone(x86_api._getfsstat)

        no_fs_api, _ = self.make_api(_FakeLib(has_getfsstat=False))
        self.assertIsNone(no_fs_api._getfsstat)
        with self.assertRaises(OSError):
            no_fs_api.mounts()

    def test_cpu_memory_swap_and_boot_time(self):
        api, lib = self.make_api()
        self.assertEqual(api.cpu_ticks(), [(10, 20, 70, 0), (5, 15, 80, 0)])
        self.assertEqual(len(lib.deallocated), 1)
        self.assertEqual(lib.deallocated[0][0], 7)
        self.assertEqual(lib.deallocated[0][2], 32)
        lib.proc_info_kr = 5
        with self.assertRaises(OSError):
            api.cpu_ticks()

        lib.sysctls["hw.memsize"] = struct.pack("<q", 16 * GB)
        mem = api.memory()
        self.assertEqual((mem["total"], mem["free"], mem["compressed"]), (16 * GB, 10, 7))
        del lib.sysctls["hw.memsize"]
        with self.assertRaises(OSError):
            api.memory()
        lib.vm_stats_kr = 3
        with self.assertRaises(OSError):
            api.memory()

        lib.sysctls["vm.swapusage"] = struct.pack("<QQQ", 2 * GB, GB, GB)
        self.assertEqual(api.swap(), (2 * GB, GB))
        lib.sysctls["vm.swapusage"] = b"short"
        with self.assertRaises(OSError):
            api.swap()

        lib.sysctls["kern.boottime"] = struct.pack("<qi", 1_700_000_000, 500_000)
        self.assertAlmostEqual(api.boot_time(), 1_700_000_000.5)
        lib.sysctls["kern.boottime"] = b"short"
        with self.assertRaises(OSError):
            api.boot_time()

    def test_net_bytes_and_mounts(self):
        api, lib = self.make_api()
        lib.net_buf = ifmsg(0x8863, macsys.IFT_ETHER, 123, 456)
        self.assertEqual(api.net_bytes(), (123, 456))
        for fail_call in (1, 2):
            lib._net_calls, lib.net_fail_call = 0, fail_call
            with self.assertRaises(OSError):
                api.net_bytes()

        entry = macsys._Statfs64()
        entry.f_bsize, entry.f_blocks, entry.f_bavail = 4096, 1000, 250
        entry.f_flags = macsys.MNT_LOCAL
        entry.f_fstypename = b"apfs\0"
        entry.f_mntonname = b"/\0"
        entry.f_mntfromname = b"/dev/disk1\0"
        lib.fs_entries = [entry]
        self.assertEqual(api.mounts(), [{
            "mount": "/", "device": "/dev/disk1", "fstype": "apfs",
            "flags": macsys.MNT_LOCAL, "total": 4096000, "free": 1024000,
        }])
        for fail_call in (1, 2):
            lib._fs_calls, lib.fs_fail_call = 0, fail_call
            with self.assertRaises(OSError):
                api.mounts()

    def test_pids_process_info_ps_and_ioreg(self):
        api, lib = self.make_api()
        lib.pid_list = [0, 12, -1, 34]
        self.assertEqual(api.pids(), [12, 34])
        for fail_call in (1, 2):
            lib._pid_calls, lib.pid_fail_call = 0, fail_call
            with self.assertRaises(OSError):
                api.pids()

        lib.proc_names[12] = b"python3"
        self.assertEqual(api.process_name(12), "python3")
        self.assertEqual(api.process_name(99), "")

        lib.proc_stats[12] = (30, 30, 4096)
        self.assertEqual(api.process_stats(12), (2500, 4096))  # 60 * 125/3 ns
        self.assertIsNone(api.process_stats(99))

        cp_ps = subprocess.CompletedProcess([], 0, stdout=PS_OUT.encode())
        with mock.patch("subprocess.run", return_value=cp_ps):
            self.assertEqual(len(macsys.MacApi.ps()), 4)
        with mock.patch("subprocess.run", side_effect=OSError("no ps")):
            self.assertIsNone(macsys.MacApi.ps())

        cp_io = subprocess.CompletedProcess([], 0, stdout=plistlib.dumps(BATTERY_AS))
        with mock.patch("subprocess.run", return_value=cp_io):
            self.assertEqual(macsys.MacApi.ioreg("AppleSmartBattery")[0]["CycleCount"], 123)
        with mock.patch("subprocess.run", side_effect=subprocess.SubprocessError("boom")):
            self.assertIsNone(macsys.MacApi.ioreg("AppleSmartBattery"))


class Strings(unittest.TestCase):
    def test_new_key_in_every_language(self):
        for lang in STRINGS:
            self.assertTrue(STRINGS[lang].get("na_sensor_mac"), lang)


if __name__ == "__main__":
    unittest.main()
