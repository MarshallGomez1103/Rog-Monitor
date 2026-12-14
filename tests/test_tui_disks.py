"""Two NVMe disks: every disk gets its own I/O rates and temperature, matched by device.

The fixture is a fake /proc + /sys of a laptop with two NVMe drives where the numbering
does not line up (the usual case with native NVMe multipath on Fedora-based images):

- nvme0n1 (system disk, btrfs on /) is a multipath head whose only path is nvme0c1n1,
  so it hangs off controller nvme1. Its own diskstats row stays at zero; the I/O is
  accounted on the hidden path disk.
- nvme1n1 (/data, ext4) is a plain namespace of controller nvme0.
- The hwmon chips are numbered in the opposite order: hwmon2 belongs to nvme0 (new
  kernels: device -> the controller), hwmon5 to nvme1 (old kernels: device -> the PCI
  function, whose nvme/ folder names the controller).

Matching by name or by index gives each disk the other one's temperature; the reader
must follow the device links.
"""

import io
import os
import tempfile
import unittest
from collections import namedtuple
from pathlib import Path
from unittest import mock

from rich.cells import cell_len
from rich.console import Console

from rog_monitor import sysinfo, ui
from rog_monitor.i18n import Translator

try:
    from test_tui_render import fixture_state
except ImportError:  # unittest from the repository root
    from tests.test_tui_render import fixture_state

Usage = namedtuple("Usage", "total used free")
GB = 1_000_000_000


def write(base: Path, rel: str, text: str = "") -> Path:
    path = base / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def link(base: Path, rel: str, target: str) -> None:
    path = base / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    os.symlink(base / target, path)


def diskstats(rows: dict) -> str:
    """/proc/diskstats lines: {name: (reads, sectors_r, writes, sectors_w, io_ticks)}."""
    out = []
    for i, (name, (r, sr, w, sw, ticks)) in enumerate(rows.items()):
        out.append(f" 259 {i} {name} {r} 0 {sr} 0 {w} 0 {sw} 0 0 {ticks} 0 0 0 0 0 0 0")
    return "\n".join(out) + "\n"


def two_nvme_tree(root: Path) -> tuple[str, str, dict]:
    proc, sys_ = root / "proc", root / "sys"
    write(proc, "mounts",
          "/dev/nvme0n1p2 / btrfs rw,ssd 0 0\n"
          "/dev/nvme0n1p2 /var/home btrfs rw,ssd 0 0\n"
          "/dev/nvme0n1p1 /boot/efi vfat rw 0 0\n"
          "/dev/nvme1n1p1 /data ext4 rw 0 0\n"
          "tmpfs /tmp tmpfs rw 0 0\n")
    write(proc, "diskstats", diskstats({
        "nvme0n1": (0, 0, 0, 0, 0), "nvme0n1p1": (0, 0, 0, 0, 0), "nvme0n1p2": (0, 0, 0, 0, 0),
        "nvme0c1n1": (100, 1000, 50, 500, 10), "nvme1n1": (10, 100, 20, 200, 5),
        "nvme1n1p1": (10, 100, 20, 200, 5), "loop0": (1, 1, 1, 1, 1)}))
    write(proc, "meminfo", "MemTotal: 16000000 kB\nMemAvailable: 8000000 kB\n")
    write(proc, "net/dev", "")

    dev = "devices/pci0000:00"
    # controllers: nvme0 at 0000:02:00.0, nvme1 at 0000:03:00.0
    write(sys_, f"{dev}/0000:02:00.0/nvme/nvme0/model", "Second SSD 1TB\n")
    write(sys_, f"{dev}/0000:03:00.0/nvme/nvme1/model", "System SSD 1TB\n")
    write(sys_, "devices/virtual/nvme-subsystem/nvme-subsys0/model", "System SSD 1TB\n")
    # block devices
    head = "devices/virtual/nvme-subsystem/nvme-subsys0/nvme0n1"
    write(sys_, f"{head}/removable", "0\n")
    write(sys_, f"{head}/multipath/nvme0c1n1", "")
    write(sys_, f"{head}/nvme0n1p1/partition", "1\n")
    write(sys_, f"{head}/nvme0n1p2/partition", "2\n")
    link(sys_, f"{head}/device", "devices/virtual/nvme-subsystem/nvme-subsys0")
    path_disk = f"{dev}/0000:03:00.0/nvme/nvme1/nvme0c1n1"
    write(sys_, f"{path_disk}/removable", "0\n")
    plain = f"{dev}/0000:02:00.0/nvme/nvme0/nvme1n1"
    write(sys_, f"{plain}/removable", "0\n")
    write(sys_, f"{plain}/nvme1n1p1/partition", "1\n")
    link(sys_, f"{plain}/device", f"{dev}/0000:02:00.0/nvme/nvme0")
    for name, target in (("nvme0n1", head), ("nvme0c1n1", path_disk), ("nvme1n1", plain)):
        link(sys_, f"block/{name}", target)
        link(sys_, f"class/block/{name}", target)
    for name, target in (("nvme0n1p1", f"{head}/nvme0n1p1"), ("nvme0n1p2", f"{head}/nvme0n1p2"),
                         ("nvme1n1p1", f"{plain}/nvme1n1p1")):
        link(sys_, f"class/block/{name}", target)
    write(sys_, "devices/virtual/block/loop0/removable", "0\n")
    link(sys_, "block/loop0", "devices/virtual/block/loop0")

    # hwmon, numbered against the controllers
    write(sys_, "class/hwmon/hwmon2/name", "nvme\n")
    write(sys_, "class/hwmon/hwmon2/temp1_input", "41000\n")
    write(sys_, "class/hwmon/hwmon2/temp1_label", "Composite\n")
    link(sys_, "class/hwmon/hwmon2/device", f"{dev}/0000:02:00.0/nvme/nvme0")
    write(sys_, "class/hwmon/hwmon5/name", "nvme\n")
    write(sys_, "class/hwmon/hwmon5/temp1_input", "53000\n")
    write(sys_, "class/hwmon/hwmon5/temp1_label", "Composite\n")
    link(sys_, "class/hwmon/hwmon5/device", f"{dev}/0000:03:00.0")
    chips = {"nvme": [sys_ / "class/hwmon/hwmon2", sys_ / "class/hwmon/hwmon5"]}
    return str(proc), str(sys_), chips


def bump(proc: str) -> None:
    """Second sample: 2 MB read on the system disk's path, 1 MB written on the second."""
    Path(proc, "diskstats").write_text(diskstats({
        "nvme0n1": (0, 0, 0, 0, 0), "nvme0n1p1": (0, 0, 0, 0, 0), "nvme0n1p2": (0, 0, 0, 0, 0),
        "nvme0c1n1": (200, 1000 + 4000, 50, 500, 20), "nvme1n1": (10, 100, 40, 200 + 2000, 9),
        "nvme1n1p1": (10, 100, 40, 2200, 9), "loop0": (1, 1, 1, 1, 1)}))


class TwoNvmeReader(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.proc, self.sys, self.chips = two_nvme_tree(Path(self.tmp.name))
        sizes = {"/": Usage(1000 * GB, 540 * GB, 460 * GB), "/var/home": Usage(1000 * GB, 540 * GB, 460 * GB),
                 "/boot/efi": Usage(GB // 2, GB // 10, GB // 2), "/data": Usage(700 * GB, 285 * GB, 415 * GB)}
        self.clock = [1000.0]
        patches = (mock.patch.object(sysinfo.time, "monotonic", lambda: self.clock[0]),
                   mock.patch.object(sysinfo, "smart_cache_path", lambda: "/nonexistent/smart.json"),
                   mock.patch.object(sysinfo, "_smartctl_present", lambda: False))
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.reader = sysinfo.SysReader(self.chips, proc_root=self.proc, sys_root=self.sys)
        self.reader._disk_usage = lambda mp: sizes[mp]

    def read(self):
        self.clock[0] += 1.0
        bump(self.proc)
        with mock.patch.object(self.reader.trim, "read", return_value=None):
            return self.reader.read()

    def test_multipath_path_disks_fold_into_their_head(self):
        stats = sysinfo._diskstats(self.proc)
        self.assertNotIn("nvme0c1n1", stats)
        self.assertEqual(stats["nvme0n1"][:4], (100, 1000, 50, 500))
        self.assertEqual(sysinfo._whole_disks(self.sys), ["nvme0n1", "nvme1n1"])

    def test_head_with_its_own_counters_is_not_counted_twice(self):
        folded = sysinfo._fold_multipath({"nvme0n1": (5, 50, 5, 50, 1),
                                          "nvme0c0n1": (5, 50, 5, 50, 1),
                                          "nvme0c1n1": (7, 70, 7, 70, 2)})
        self.assertEqual(folded, {"nvme0n1": (5, 50, 5, 50, 1)})
        two_paths = sysinfo._fold_multipath({"nvme0n1": (0, 0, 0, 0, 0),
                                             "nvme0c0n1": (5, 50, 5, 50, 1),
                                             "nvme0c1n1": (7, 70, 7, 70, None)})
        self.assertEqual(two_paths, {"nvme0n1": (12, 120, 12, 120, 1)})

    def test_hwmon_chips_map_to_controllers_by_device_not_index(self):
        self.assertEqual(self.reader._nvme_temp_by_ctrl(), {"nvme0": 41.0, "nvme1": 53.0})

    def test_both_disks_get_their_own_io_and_temperature(self):
        data = self.read()
        disks = {d["block_dev"]: d for d in data["disks"]}
        self.assertEqual(sorted(disks), ["nvme0n1", "nvme1n1"])  # ESP skipped, one row per device
        system, second = disks["nvme0n1"], disks["nvme1n1"]
        self.assertEqual(system["temp"], 53.0)  # controller nvme1 through the multipath link
        self.assertEqual(second["temp"], 41.0)
        self.assertAlmostEqual(system["read_mbps"], 2.05, places=2)  # 4000 sectors in 1 s
        self.assertEqual(system["write_mbps"], 0.0)
        self.assertAlmostEqual(second["write_mbps"], 1.02, places=2)
        # the depth line (temp_info) agrees with the live sensor of each disk
        self.assertEqual(system["temp_info"]["c"], 53.0)
        self.assertEqual(second["temp_info"]["c"], 41.0)
        io_rows = {d["dev"]: d for d in data["disk_io"]}
        self.assertEqual(sorted(io_rows), ["nvme0n1", "nvme1n1"])
        self.assertEqual(io_rows["nvme0n1"]["temp"], 53.0)
        self.assertEqual(sorted(data["nvme_temps"]), [41.0, 53.0])

    def test_system_panel_has_one_aligned_row_per_disk(self):
        data = self.read()
        st = fixture_state()
        st["sys"].update(disks=data["disks"], disk_io=data["disk_io"])
        console = Console(width=160, file=io.StringIO(), force_terminal=False)
        console.print(ui.system_panel(st, Translator("en"), ui.THEMES["rog"], smart=False))
        lines = [ln for ln in console.file.getvalue().splitlines() if "MB/s" in ln]
        self.assertEqual(len(lines), 2, lines)  # one row per disk, no duplicate lines
        self.assertIn("53°C", lines[0] + lines[1])
        self.assertIn("41°C", lines[0] + lines[1])
        for col in ("MB/s", "°C"):
            self.assertEqual(len({cell_len(ln[:ln.index(col)]) for ln in lines}), 1, col)


if __name__ == "__main__":
    unittest.main()
