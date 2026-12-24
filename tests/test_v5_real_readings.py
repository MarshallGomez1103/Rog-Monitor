"""What the readers publish from a fake computer: the same output the pages are tested with.

`python tests/test_v5_real_readings.py --dump [--bare]` prints it as JSON.
"""
import json
import os
import sys
import tempfile
import unittest
from collections import namedtuple
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from rog_monitor import macsys, sysinfo, winsys  # noqa: E402
from rog_monitor.cpu_info import CpuInfoReader  # noqa: E402
from rog_monitor.power import BatteryReader  # noqa: E402

Usage = namedtuple("Usage", "total used free")
GIB = 1024 ** 3
MEM_KB = 48922032
NEW_KEYS = ("processes", "threads", "fds", "committed_gb", "commit_limit_gb", "shared_gb",
            "zram_active", "zram_used_gb", "zram_ratio", "mem_speed_mts", "mem_speed_rated_mts",
            "mem_slots_used", "mem_slots_total", "mem_type", "mem_form_factor",
            "hw_reserved_mb", "mem_modules", "mem_dmi_failed")


def _module(n, gib, maker, part, rated):
    p = f"MEMORY_DEVICE_{n}_"
    return "".join(f"{p}{k}={v}\n" for k, v in (
        ("SIZE", gib * GIB), ("FORM_FACTOR", "SODIMM"), ("TYPE", "DDR5"), ("SPEED_MTS", rated),
        ("MANUFACTURER", maker), ("SERIAL_NUMBER", f"SERIAL-{n}-SECRET"),
        ("PART_NUMBER", part), ("CONFIGURED_SPEED_MTS", 4800)))


UDEV = ("ID_VENDOR=Example\nMEMORY_ARRAY_NUM_DEVICES=2\n"
        + _module(0, 16, "Maker One", "PART-16", 4800)
        + _module(1, 32, "Maker Two", "PART-32", 5600))
IW = ("Connected to 02:00:00:00:00:01 (on wlan0)\n\tSSID: example\n\tsignal: -52 dBm\n"
      "\trx bitrate: 866.7 MBit/s VHT-MCS 9\n\ttx bitrate: 1200.9 MBit/s HE-MCS 11\n")


def fake_run(calls=None, fail=False):
    def run(argv):
        if calls is not None:
            calls.append(list(argv))
        if fail:
            return None
        return UDEV if argv[0] == "udevadm" else IW
    return run


def _write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{text}\n")


def make_tree(root: Path, bare: bool = False):
    """A laptop: zram, two modules, Wi-Fi, a tunnel and a battery that does not count cycles.
    `bare` has no zram."""
    proc, sysr = root / "proc", root / "sys"
    _write(proc, "meminfo", "\n".join(f"{k}: {v} kB" for k, v in (
        ("MemTotal", MEM_KB), ("MemAvailable", 30000000), ("Buffers", 4000), ("Cached", 9000000),
        ("Shmem", 2448984), ("SwapTotal", 16777212), ("SwapFree", 1000000),
        ("CommitLimit", 41238228), ("Committed_AS", 64076712))))
    _write(proc, "loadavg", "3.09 1.66 1.73 2/2534 4321")
    _write(proc, "sys/fs/file-nr", "18137\t0\t9223372036854775807")
    for pid in (1, 2, 300, 4321):
        (proc / str(pid)).mkdir()
    _write(proc, "cpuinfo", "processor\t: 0\nmodel name\t: Example CPU")
    hw = "class/hwmon/hwmon3"
    _write(sysr, f"{hw}/name", "coretemp")
    _write(sysr, f"{hw}/temp1_label", "Package id 0")
    _write(sysr, f"{hw}/temp1_max", "100000")
    _write(sysr, f"{hw}/temp1_crit", "100000")
    if not bare:
        _write(sysr, "block/zram0/disksize", str(16 * GIB))
        _write(sysr, "block/zram0/mm_stat", f"{6 * GIB} {2 * GIB} {int(2.5 * GIB)} 0 0 0 0 0 0")
    (sysr / "class/dmi/id").mkdir(parents=True)
    for name, extra in (("wlan0", {"wireless/status": "0"}), ("enp1s0", {}),
                        ("tailscale0", {"tun_flags": "0x1001", "speed": "10000"})):
        for rel, text in {"operstate": "up", "carrier": "1", "mtu": "1500",
                          "address": "02:00:00:00:00:02", **extra}.items():
            _write(sysr, f"class/net/{name}/{rel}", text)
    bat = "class/power_supply/BAT0"
    for rel, text in (("capacity", "79"), ("status", "Not charging"), ("cycle_count", "0"),
                      ("power_now", "0"), ("charge_control_end_threshold", "80"),
                      ("energy_full", "77244000"), ("energy_full_design", "90001000"),
                      ("energy_now", "61023000"), ("voltage_now", "16348000")):
        _write(sysr, f"{bat}/{rel}", text)
    _write(proc, "net/dev", "h\nh\n" + "\n".join(
        f"{n}: 1000 1 0 0 0 0 0 0 2000 1 0 0 0 0 0 0" for n in ("wlan0", "enp1s0", "tailscale0")))


def sys_reader(root: Path, run):
    reader = sysinfo.SysReader({}, proc_root=str(root / "proc"), sys_root=str(root / "sys"),
                               run=run)
    reader._disk_usage = lambda mp: Usage(2e12, 1e12, 1e12)
    return reader


def read_sys(reader):
    with mock.patch.object(sysinfo, "smart_cache_path", lambda: os.devnull + ".none"), \
            mock.patch.object(sysinfo, "_smartctl_present", lambda: False), \
            mock.patch.object(sysinfo.os, "getloadavg", lambda: (1.0, 1.0, 1.0), create=True), \
            mock.patch.object(reader.trim, "read", return_value=None):
        return reader.read()


def snapshot(bare: bool = False) -> dict:
    """`bare`: no zram, and neither the firmware table nor the Wi-Fi link can be read."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        make_tree(root, bare)
        battery = BatteryReader()
        battery.path, battery.ac_paths = root / "sys/class/power_supply/BAT0", []
        return {"sys": read_sys(sys_reader(root, fake_run(fail=bare))),
                "cpu": {"info": CpuInfoReader(root / "proc", root / "sys").read()},
                "battery": battery.read()}


class RealReadings(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        make_tree(self.root)

    def test_counts_commit_zram_and_thermal_ceiling_come_from_the_system(self):
        data = snapshot()
        sysd = data["sys"]
        self.assertEqual((sysd["processes"], sysd["threads"], sysd["fds"]), (4, 2534, 18137))
        self.assertEqual(data["cpu"]["info"]["tjmax"], 100)
        self.assertAlmostEqual(sysd["committed_gb"], 64076712 / 1024 ** 2)
        self.assertAlmostEqual(sysd["commit_limit_gb"], 41238228 / 1024 ** 2)
        self.assertAlmostEqual(sysd["shared_gb"], 2448984 / 1024 ** 2)
        self.assertEqual((sysd["zram_active"], sysd["zram_used_gb"], sysd["zram_ratio"]),
                         (True, 2.5, 3.0))

    def test_memory_modules_are_read_once_without_serial_numbers(self):
        calls = []
        reader = sys_reader(self.root, fake_run(calls))
        first, sysd = read_sys(reader), read_sys(reader)
        self.assertEqual(sum(c[0] == "udevadm" for c in calls), 1)
        self.assertEqual(first["mem_modules"], sysd["mem_modules"])
        self.assertEqual((sysd["mem_speed_mts"], sysd["mem_speed_rated_mts"]),
                         (4800, [4800, 5600]))
        self.assertEqual((sysd["mem_slots_used"], sysd["mem_slots_total"]), (2, 2))
        self.assertEqual((sysd["mem_type"], sysd["mem_form_factor"]), ("DDR5", "SODIMM"))
        self.assertEqual(sysd["hw_reserved_mb"], round((48 * GIB - MEM_KB * 1024) / 1024 ** 2))
        self.assertEqual(sysd["mem_modules"][1],
                         {"size_gb": 32.0, "maker": "Maker Two", "part": "PART-32",
                          "speed_mts": 5600})
        self.assertNotIn("SECRET", json.dumps(sysd))

    def test_wifi_asks_the_link_every_5_s_at_most_and_tunnels_have_no_hardware(self):
        calls, now = [], [100.0]
        with mock.patch.object(sysinfo.time, "monotonic", lambda: now[0]):
            reader = sys_reader(self.root, fake_run(calls))
            for step in (0, 1, 3, 2):  # 100, 101, 104, 106
                now[0] += step
                ifaces = {e["iface"]: e for e in read_sys(reader)["net_ifaces"]}
        self.assertEqual([c for c in calls if c[0] == "iw"],
                         [["iw", "dev", "wlan0", "link"]] * 2)
        self.assertEqual((ifaces["wlan0"]["speed_mbps"], ifaces["wlan0"]["signal_dbm"]),
                         (1200.9, -52))
        tunnel = ifaces["tailscale0"]
        self.assertEqual((tunnel["mac"], tunnel["driver"], tunnel["speed_mbps"]),
                         (None, None, None))

    def test_windows_and_mac_publish_the_same_keys(self):
        api = mock.Mock()
        api.net_bytes.return_value = (0, 0)
        api.memory.return_value = {"total_phys": 16 * GIB, "avail_phys": 8 * GIB,
                                   "total_page": 20 * GIB, "avail_page": 9 * GIB}
        api.fixed_drives.return_value = []
        api.uptime_s.return_value = 5.0
        api.processes.return_value = [(4, "System"), (1200, "game.exe")]
        api.bios.return_value = {}
        win = winsys.WinSysReader(api).read()
        self.assertEqual(win["processes"], 2)
        self.assertEqual((win["committed_gb"], win["commit_limit_gb"]), (11.0, 20.0))
        mac_api = mock.Mock()
        mac_api.memory.return_value = None
        mac_api.swap.return_value = None
        mac_api.net_bytes.return_value = (0, 0)
        mac_api.mounts.return_value = []
        mac_api.boot_time.return_value = None
        mac_api.pids.return_value = [1, 300, 4321]
        mac_api.sysctl_str.return_value = None
        with mock.patch.object(macsys.os, "getloadavg", lambda: (1.0, 1.0, 1.0), create=True):
            mac = macsys.MacSysReader(mac_api).read()
        for key in NEW_KEYS:
            self.assertIn(key, win)
            if key != "processes":
                self.assertIsNone(mac[key], key)
        self.assertEqual(mac["processes"], 3)


if __name__ == "__main__":
    if "--dump" in sys.argv:
        print(json.dumps(snapshot(bare="--bare" in sys.argv)))
    else:
        unittest.main()
