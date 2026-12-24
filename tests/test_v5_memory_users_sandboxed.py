"""Computers unlike the usual one: a browser that hides its sandboxed processes (they must still
count as the browser, without counting the shared pages once per process), a dedicated card on the
first graphics page, and a Mac, where only `ps` sees the programs of other users."""

import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import macsys, memory_users
from rog_monitor.procs import PAGE_KB
from tests import test_v5_memory_users as usual


class SandboxedProcessesTest(unittest.TestCase):
    def test_helpers_without_a_readable_executable_count_as_their_browser(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        proc = Path(tmp.name)
        (proc / "meminfo").write_text("MemTotal: 16777216 kB\n")

        def process(pid, name, ppid, rss, shared, exe=None):
            entry = proc / str(pid)
            entry.mkdir()
            fields = ["0"] * 30
            fields[0], fields[1], fields[21] = "S", str(ppid), str(rss * 1024 // PAGE_KB)
            (entry / "stat").write_text(f"{pid} ({name}) {' '.join(fields)}\n")
            pages = [rss, rss, shared]
            (entry / "statm").write_text(" ".join(str(mb * 1024 // PAGE_KB) for mb in pages))
            (entry / "cmdline").write_bytes(b"/usr/lib64/firefox/firefox\0-contentproc\0")
            if exe:
                os.symlink(exe, entry / "exe")

        process(10, "firefox", 1, 500, 100, exe="/usr/lib64/firefox/firefox")
        process(11, "Isolated Web Co", 10, 400, 150)
        process(12, "Web Content", 10, 300, 150)
        self.assertEqual(memory_users.read("ram", proc=proc)["programs"],
                         [{"name": "firefox", "count": 3, "mb": 800.0}])


class FirstPageCardTest(unittest.TestCase):
    """The first graphics page shows the integrated chip, or a dedicated card without one."""

    def setUp(self):
        self.fake = usual.MemoryUsersTest()
        self.addCleanup(self.fake.doCleanups)
        self.fake.setUp()

    def _amd(self, *files):
        self.fake._card("0000:03:00.0", "0x1002", vram_mb=16384)
        for name in files:
            (self.fake.sys / "sys/bus/pci/devices/0000:03:00.0" / name).write_text("3\n")
        self.fake._client(200, 4, "/dev/dri/renderD128",
                          "drm-driver:\tamdgpu\ndrm-pdev:\t0000:03:00.0\ndrm-client-id:\t9\n"
                          "drm-memory-vram:\t1048576 KiB\ndrm-memory-gtt:\t2048 KiB\n")

    def _arc(self):
        self.fake._card("0000:04:00.0", "0x8086")
        self.fake._client(200, 4, "/dev/dri/renderD128",
                          "drm-driver:\txe\ndrm-pdev:\t0000:04:00.0\ndrm-client-id:\t9\n"
                          "drm-resident-vram0:\t1048576 KiB\ndrm-resident-gtt:\t2048 KiB\n")

    def _check(self, shared, total_mb, mb):
        reply = memory_users.read("integrated", proc=self.fake.proc)
        self.assertEqual((reply["state"], reply["shared"], reply["total_mb"], reply["programs"]),
                         ("ok", shared, total_mb, [{"name": "blender", "count": 1, "mb": mb}]))

    def test_a_lone_dedicated_amd_card_counts_its_own_memory(self):
        self._amd("mem_busy_percent", "pcie_bw")
        self._check(False, 16384, 1024.0)

    def test_a_dedicated_amd_card_without_the_memory_load_figure(self):
        self._amd("pcie_bw")  # the RX Vega 56 and 64
        self._check(False, 16384, 1024.0)

    def test_a_lone_integrated_amd_chip_uses_the_ram(self):
        self._amd()
        (self.fake.proc / "meminfo").write_text("MemTotal: 33554432 kB\n")
        self._check(True, 32768, 1026.0)

    def test_a_lone_arc_card_counts_its_own_memory(self):
        self._arc()
        self._check(False, None, 1024.0)

    def test_an_arc_card_beside_an_nvidia_one_takes_the_first_page(self):
        self.fake._card("0000:01:00.0", "0x10de", status="suspended")
        self._arc()
        self._check(False, None, 1024.0)
        dedicated = memory_users.read("dedicated", proc=self.fake.proc)
        self.assertEqual(dedicated["state"], "asleep")  # that page keeps the NVIDIA card


class MacTest(unittest.TestCase):
    def test_the_programs_of_other_users_are_in_the_first_reading(self):
        class Api:
            memory = staticmethod(lambda: {"total": 16 << 30})
            pids = staticmethod(lambda: [1, 2, 3])
            process_stats = staticmethod(lambda pid: (0, 500 << 20) if pid == 3 else None)
            process_name = staticmethod(lambda pid: "Safari")

            @staticmethod
            def ps():
                time.sleep(0.1)  # as slow as the real one: a background read would come late
                return [(1, "launchd", 0.0, 20480), (2, "WindowServer", 3.0, 900 * 1024)]

        with mock.patch.object(macsys, "MacApi", Api):
            reply = memory_users.read("ram", system="darwin")
        self.assertEqual([(row["name"], row["mb"]) for row in reply["programs"]],
                         [("WindowServer", 900.0), ("Safari", 500.0), ("launchd", 20.0)])


if __name__ == "__main__":
    unittest.main()
