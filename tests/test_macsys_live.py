"""libSystem e IOKit reales: solo corre en macOS (job macos-latest del CI).

Comprueba que las firmas ctypes, las estructuras y el análisis de ioreg/ps dan
datos con sentido en un Mac de verdad; en Linux/Windows se salta entera."""

import os
import sys
import time
import unittest

if sys.platform == "darwin":
    from rog_monitor import macsys


@unittest.skipUnless(sys.platform == "darwin", "solo macOS")
class LiveMacApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = macsys.MacApi()

    def test_sysctl(self):
        self.assertTrue(self.api.sysctl_str("machdep.cpu.brand_string"))
        self.assertTrue(self.api.sysctl_str("hw.model"))
        self.assertGreaterEqual(self.api.sysctl_int("hw.logicalcpu"), 1)

    def test_ticks_por_nucleo(self):
        ticks = self.api.cpu_ticks()
        self.assertEqual(len(ticks), os.cpu_count())
        self.assertTrue(all(len(t) == 4 for t in ticks))
        self.assertGreater(sum(sum(t) for t in ticks), 0)

    def test_memoria_swap_y_arranque(self):
        m = self.api.memory()
        self.assertGreater(m["total"], 1024 ** 3)
        pages = m["free"] + m["active"] + m["inactive"] + m["wired"]
        self.assertLessEqual(pages * m["page_size"], m["total"] * 1.1)
        total, used = self.api.swap()
        self.assertLessEqual(used, total)
        self.assertLess(self.api.boot_time(), time.time())

    def test_red_y_volumenes(self):
        rx, tx = self.api.net_bytes()
        self.assertGreaterEqual(rx, 0)
        self.assertGreaterEqual(tx, 0)
        mounts = self.api.mounts()
        self.assertIn("/", [m["mount"] for m in mounts], mounts)
        root = next(m for m in mounts if m["mount"] == "/")
        self.assertEqual(root["fstype"], "apfs")
        self.assertGreater(root["total"], root["free"])

    def test_procesos_propios_y_tiempo_de_cpu(self):
        pids = self.api.pids()
        me = os.getpid()
        self.assertIn(me, pids)
        self.assertTrue(self.api.process_name(me).lower().startswith("python"))
        busy_until = time.process_time() + 0.3
        while time.process_time() < busy_until:
            pass
        cpu_ns, rss = self.api.process_stats(me)
        own = time.process_time()
        # misma escala que el reloj de Python (detecta un timebase mal aplicado)
        self.assertGreater(cpu_ns / 1e9, own * 0.5)
        self.assertLess(cpu_ns / 1e9, own * 2 + 0.5)
        self.assertGreater(rss, 1024 * 1024)
        rows = self.api.ps()
        self.assertTrue(any(r[0] == me for r in rows))

    def test_ioreg(self):
        gpus = self.api.ioreg("IOAccelerator")
        self.assertIsInstance(gpus, list)  # una VM de CI puede no tener GPU
        self.assertIsInstance(self.api.ioreg("AppleSmartBattery"), list)

    def test_lectores_completos(self):
        api = self.api
        cpu, procs = macsys.MacCpuReader(api), macsys.MacProcReader(api)
        cpu.read(), procs.read()
        time.sleep(0.5)
        out = cpu.read()
        self.assertIsNotNone(out["usage"])
        self.assertEqual(len(out["core_grid"]), os.cpu_count())
        sysd = macsys.MacSysReader(api).read()
        self.assertGreater(sysd["ram_total_gb"], 0)
        self.assertGreater(sysd["ram_percent"], 0)
        self.assertTrue(sysd["disks"])
        self.assertTrue(sysd["disks"][0]["system"])
        self.assertGreater(sysd["uptime_s"], 0)
        self.assertTrue(procs.read(top=5, include_idle=True))
        self.assertTrue(procs.top_memory(3))
        macsys.MacBatteryReader(api).read()  # None en un runner sin batería
        macsys.MacGpuReader(api).read()
        info = macsys.MacCpuInfoReader(api).read()
        self.assertEqual(info["logical_cpus"], os.cpu_count())


if __name__ == "__main__":
    unittest.main()
