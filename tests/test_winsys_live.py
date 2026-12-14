"""Real WinAPI: only runs on Windows (windows-latest CI job).

Checks that the ctypes signatures and structures return sensible data on
a real Windows; on Linux/macOS it is skipped entirely."""

import sys
import time
import unittest

if sys.platform == "win32":
    from rog_monitor import winsys


@unittest.skipUnless(sys.platform == "win32", "Windows only")
class LiveWinApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = winsys.WinApi()

    def test_cpu_times_total_and_per_core(self):
        idle, kernel, user = self.api.system_times()
        self.assertGreater(kernel + user, 0)
        self.assertLessEqual(idle, kernel)
        cores = self.api.per_cpu_times()
        self.assertGreaterEqual(len(cores), 1)
        self.assertEqual(len(self.api.cpu_mhz()), len(cores))

    def test_memory_and_uptime(self):
        mem = self.api.memory()
        self.assertGreater(mem["total_phys"], 512 * 1024 ** 2)
        self.assertLessEqual(mem["avail_phys"], mem["total_phys"])
        self.assertGreater(self.api.uptime_s(), 0)

    def test_cpu_name_and_bios(self):
        self.assertTrue(self.api.cpu_name())
        self.assertIsInstance(self.api.bios(), dict)

    def test_disks_network_and_processes(self):
        drives = self.api.fixed_drives()
        self.assertTrue(any(d["root"].upper().startswith("C:") for d in drives), drives)
        rx, tx = self.api.net_bytes()
        self.assertGreaterEqual(rx, 0)
        procs = self.api.processes()
        self.assertGreater(len(procs), 5)
        own = [p for p in procs if p[0] == __import__("os").getpid()]
        self.assertTrue(own, "the process itself must show up")
        self.assertIsNotNone(self.api.process_stats(own[0][0]))

    def test_full_readers(self):
        api = winsys.WinApi()
        cpu = winsys.WinCpuReader(api, None)
        procs = winsys.WinProcReader(api)
        cpu.read(), procs.read()
        time.sleep(0.3)
        out = cpu.read()
        self.assertIsNotNone(out["usage"])
        self.assertTrue(out["core_grid"])
        sysd = winsys.WinSysReader(api, None).read()
        self.assertGreater(sysd["ram_total_gb"], 0)
        self.assertTrue(sysd["disks"])
        self.assertTrue(procs.read(top=3, include_idle=True))
        winsys.WinBatteryReader(api).read()  # None on machines without a battery


if __name__ == "__main__":
    unittest.main()
