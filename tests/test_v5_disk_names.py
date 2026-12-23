"""A disk keeps its whole name in the data; only the terminal shortens it, to its column."""
import io
import json
import tempfile
import unittest
from collections import namedtuple
from pathlib import Path
from unittest import mock

from rich.console import Console

from rog_monitor import sysinfo, ui, winsys
from rog_monitor.i18n import Translator

try:
    from test_tui_render import fixture_state
    from test_winsys import FakeApi
except ImportError:  # unittest from the repository root
    from tests.test_tui_render import fixture_state
    from tests.test_winsys import FakeApi

Usage = namedtuple("Usage", "total used free")
MOUNT = "/var/mnt/Games-And-Videos"


def linux_disks() -> list[dict]:
    with tempfile.TemporaryDirectory() as tmp:
        proc = Path(tmp) / "proc"
        proc.mkdir()
        (proc / "mounts").write_text(f"/dev/sdz1 {MOUNT} ext4 rw 0 0\n")
        with mock.patch.object(sysinfo, "smart_cache_path", lambda: "/nonexistent/smart.json"), \
                mock.patch.object(sysinfo, "_smartctl_present", lambda: False):
            reader = sysinfo.SysReader({}, proc_root=str(proc), sys_root=str(Path(tmp) / "sys"))
            reader._disk_usage = lambda mp: Usage(2e12, 1e12, 1e12)
            with mock.patch.object(reader.trim, "read", return_value=None):
                return reader.read()["disks"]


def system_rows(label: str) -> str:
    state = fixture_state()
    state["sys"]["disks"] = [{"label": label, "percent": 50, "used_gb": 500.0, "total_gb": 1000.0}]
    out = io.StringIO()
    Console(width=160, file=out, force_terminal=False).print(
        ui.system_panel(state, Translator("en"), ui.THEMES["rog"], smart=False))
    return out.getvalue()


class DiskNames(unittest.TestCase):
    def test_a_long_mount_name_arrives_whole_in_json(self):
        (disk,) = json.loads(json.dumps(linux_disks()))
        self.assertEqual((disk["mount"], disk["label"]), (MOUNT, "Games-And-Videos"))

    def test_a_long_windows_volume_name_arrives_whole(self):
        api = FakeApi()
        api.fixed_drives = lambda: [{"root": "D:\\", "label": "Games-And-Videos", "fstype": "ntfs"}]
        reader = winsys.WinSysReader(api, None, disk_usage=lambda root: Usage(2e12, 1e12, 1e12))
        self.assertEqual([d["label"] for d in reader._disks()], ["D: Games-And-Videos"])

    def test_the_terminal_shortens_a_long_name_to_its_column(self):
        shown = system_rows("Games-And-Videos")
        self.assertIn("Games-And-V…", shown)
        self.assertNotIn("Games-And-Videos", shown)


if __name__ == "__main__":
    unittest.main()
