"""Who uses the RAM and the video memory, read from a fake /proc and a fake /sys.

tests/fixtures/v5-memory-users.json is what these trees give; the page test reads the same file,
so a field the reader does not send cannot be drawn.
"""

import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import gpu_clocks, memory_users
from rog_monitor.procs import PAGE_KB

FIXTURE = Path(__file__).parent / "fixtures" / "v5-memory-users.json"
FIREFOX = "/usr/lib64/firefox/firefox"


class MemoryUsersTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.proc = Path(tmp.name) / "proc"
        self.proc.mkdir()
        self.sys = Path(tmp.name) / "sysroot"
        (self.sys / "sys/bus/pci/devices").mkdir(parents=True)
        env = mock.patch.dict(os.environ, {"ROG_SYSFS_ROOT": str(self.sys)})
        env.start()
        self.addCleanup(env.stop)
        (self.proc / "meminfo").write_text("MemTotal:       16777216 kB\n")
        self.expected = json.loads(FIXTURE.read_text())
        self._programs()

    def _process(self, pid, name, mb, ppid=1, exe=None, pss=None):
        entry = self.proc / str(pid)
        entry.mkdir()
        fields = ["0"] * 30
        fields[0], fields[1], fields[21] = "S", str(ppid), str(mb * 1024 // PAGE_KB)
        (entry / "stat").write_text(f"{pid} ({name}) {' '.join(fields)}\n")
        os.symlink(exe or f"/usr/bin/{name.rsplit('/', 1)[-1]}", entry / "exe")
        if pss is not None:
            (entry / "smaps_rollup").write_text(f"Rss: {mb * 1024} kB\nPss: {pss * 1024} kB\n")

    def _programs(self):
        # one program, three processes with their own names; shared pages are counted once
        self._process(100, "firefox", 900, exe=FIREFOX, pss=700)
        self._process(101, "Isolated Web Co", 800, ppid=100, exe=FIREFOX, pss=500)
        self._process(102, "WebExtensions", 400, ppid=100, exe=FIREFOX, pss=200)
        self._process(200, "blender", 2048)
        self._process(300, "code", 100)
        self._process(301, "code", 100)
        for pid, (name, mb) in enumerate(
            [("plasmashell", 600), ("kwin_wayland", 500), ("discord", 450), ("steam", 300),
             ("ptyxis", 120), ("pipewire", 80), ("dolphin", 70), ("baloo_file", 60),
             ("/opt/x/konsole", 50), ("xdg-portal", 40)], start=400):
            self._process(pid, name, mb)
        self._process(2, "kworker/0:1", 0)  # a kernel thread holds no memory
        self._process(os.getpid(), "python3", 999)  # the reader itself is not listed

    def _card(self, slot, vendor, status="active", vram_mb=None):
        dev = self.sys / "sys/bus/pci/devices" / slot
        (dev / "power").mkdir(parents=True)
        (dev / "vendor").write_text(vendor + "\n")
        (dev / "class").write_text("0x030000\n")
        (dev / "power/runtime_status").write_text(status + "\n")
        if vram_mb:
            (dev / "mem_info_vram_total").write_text(str(vram_mb * 1048576) + "\n")

    def _client(self, pid, fd, node, text):
        entry = self.proc / str(pid)
        (entry / "fd").mkdir(exist_ok=True)
        (entry / "fdinfo").mkdir(exist_ok=True)
        os.symlink(node, entry / "fd" / str(fd))
        (entry / "fdinfo" / str(fd)).write_text(text)

    def test_ram_is_grouped_by_program(self):
        self.assertEqual(memory_users.read("ram", proc=self.proc), self.expected["ram"])

    def test_video_memory_of_amd_and_intel_counts_each_client_once(self):
        self._card("0000:00:02.0", "0x8086")
        self._card("0000:06:00.0", "0x1002", vram_mb=8192)
        intel = ("pos:\t0\ndrm-driver:\ti915\ndrm-pdev:\t0000:00:02.0\ndrm-client-id:\t7\n"
                 "drm-total-system0:\t300 MiB\ndrm-resident-system0:\t256 MiB\n")
        self._client(100, 5, "/dev/dri/renderD128", intel)
        self._client(101, 7, "/dev/dri/renderD128", intel)  # the same client, inherited
        self._client(200, 4, "/dev/dri/renderD129",
                     "drm-driver:\tamdgpu\ndrm-pdev:\t0000:06:00.0\ndrm-client-id:\t9\n"
                     "drm-memory-vram:\t1048576 KiB\ndrm-memory-gtt:\t2048 KiB\n")
        self._client(200, 5, "/dev/null", "pos:\t0\n")
        for target in ("integrated", "dedicated"):
            self.assertEqual(memory_users.read(target, proc=self.proc), self.expected[target])

    def test_a_sleeping_card_is_never_asked(self):
        self._card("0000:01:00.0", "0x10de", status="suspended")
        with mock.patch.object(gpu_clocks, "read_vram_processes") as ask, \
                mock.patch.object(gpu_clocks, "read_telemetry") as total:
            reply = memory_users.read("dedicated", proc=self.proc)
        self.assertEqual((reply["ok"], reply["state"], reply["programs"]), (True, "asleep", []))
        ask.assert_not_called()
        total.assert_not_called()

    def test_nvidia_processes_come_from_nvml(self):
        self._card("0000:01:00.0", "0x10de")
        rows = [{"pid": 200, "vram_mb": 3000, "type": "C"},
                {"pid": 200, "vram_mb": 3000, "type": "G"},  # in both lists, counted once
                {"pid": 100, "vram_mb": 128, "type": "G"},
                {"pid": 999999, "vram_mb": 64, "type": "G"}]  # already gone
        with mock.patch.object(gpu_clocks, "read_vram_processes", return_value=rows), \
                mock.patch.object(gpu_clocks, "read_telemetry",
                                  return_value={"vram_total": 8192.0}):
            reply = memory_users.read("dedicated", proc=self.proc)
        self.assertEqual(reply["programs"], [{"name": "blender", "count": 1, "mb": 3000.0},
                                             {"name": "firefox", "count": 1, "mb": 128.0}])
        self.assertEqual((reply["own_only"], reply["total_mb"]), (False, 8192))
        with mock.patch.object(gpu_clocks, "read_vram_processes",
                               side_effect=gpu_clocks.NvmlError("no")):
            self.assertFalse(memory_users.read("dedicated", proc=self.proc)["ok"])

    def test_a_card_that_is_not_there_has_no_list(self):
        self._card("0000:00:02.0", "0x8086")
        reply = memory_users.read("dedicated", proc=self.proc)
        self.assertEqual((reply["ok"], reply["state"]), (True, "none"))

    def test_the_command_prints_one_json_line(self):
        out = io.StringIO()
        with mock.patch.object(memory_users, "read", return_value=self.expected["ram"]) as read, \
                contextlib.redirect_stdout(out):
            self.assertEqual(memory_users.main(["--json", "--target", "ram"]), 0)
        read.assert_called_once_with("ram")
        self.assertEqual(json.loads(out.getvalue()), self.expected["ram"])


if __name__ == "__main__":
    unittest.main()
