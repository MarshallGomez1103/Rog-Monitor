"""TUI en macOS, simulada: lectores de macsys.py con una API falsa.

Corre en cualquier sistema. La prueba contra libSystem/IOKit reales está en
tests/test_macsys_live.py y solo corre en macOS (job de CI macos-latest).
"""

import copy
import ctypes
import io
import json
import os
import plistlib
import struct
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
    """Un if_msghdr2 de 160 bytes (32 de cabecera + if_data64 de 128)."""
    head = macsys._IFM_HDR.pack(160, 5, mtype, 0, flags, 1, 0, 0, 0, 0)
    data = bytearray(128)
    data[0] = ifi_type
    struct.pack_into("<QQ", data, 64, ibytes, obytes)
    return head + bytes(data)


def addr_msg() -> bytes:
    """Un RTM_NEWADDR (0x0c) intercalado que hay que saltar."""
    return struct.pack("<HBB", 20, 5, 0x0C) + bytes(16)


BATTERY_AS = [{  # MacBook Air M2 enchufado y cargando (ioreg -a, Apple Silicon)
    "BatteryInstalled": True, "CurrentCapacity": 76, "MaxCapacity": 100,
    "AppleRawCurrentCapacity": 3420, "AppleRawMaxCapacity": 4500, "DesignCapacity": 5000,
    "Voltage": 12500, "Amperage": 1500, "InstantAmperage": 1600, "IsCharging": True,
    "ExternalConnected": True, "FullyCharged": False, "CycleCount": 123,
    "Temperature": 3050,
}]
BATTERY_INTEL_DISCHARGING = [{  # MacBook Pro Intel: capacidades en mAh, amperaje negativo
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
basura
"""


def mount(path, device, fstype="apfs", flags=macsys.MNT_LOCAL, total=500e9, free=200e9):
    return {"mount": path, "device": device, "fstype": fstype, "flags": flags,
            "total": int(total), "free": int(free)}


class FakeMacApi:
    """Misma interfaz que macsys.MacApi, con contadores que avanzan por llamada."""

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
        # núcleo 0: 50 % ocupado; núcleo 1: 10 % (por llamada: 100 ticks)
        return [(30 * t, 20 * t, 50 * t, 0), (5 * t, 5 * t, 90 * t, 0)]

    def memory(self):
        self._maybe_fail("memory")
        pages = GB // PAGE
        # 16 GiB: apps 6 GiB (7 - 1 purgable), wired 2, comprimida 1 -> 9 GiB usados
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
        return 1_000_000 * t, 250_000 * t  # 8 Mbit/s y 2 Mbit/s con 1 s entre lecturas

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
        return [1, 0, 300, 400, 101, 500]  # 0 nunca sale de libproc real; se ignora igual

    def process_name(self, pid):
        return {300: "python3", 400: "Terminal", 1: "launchd"}.get(pid, "")

    def process_stats(self, pid):
        t = self.tick
        return {300: (2_000_000_000 * t, 3 * GB),  # 2 s de CPU por tick
                400: (0, 100 * 1048576)}.get(pid)  # 1, 101 y 500: de otro usuario

    def ps(self):
        return list(self.ps_rows)

    def ioreg(self, cls):
        return {"AppleSmartBattery": self.battery, "IOAccelerator": self.gpu}.get(cls, [])


class Parsers(unittest.TestCase):
    def test_tamanos_iguales_a_los_de_macos(self):
        self.assertEqual(ctypes.sizeof(macsys._VmStats64), 152)
        self.assertEqual(macsys.HOST_VM_INFO64_COUNT, 38)
        self.assertEqual(ctypes.sizeof(macsys._ProcTaskInfo), 96)
        self.assertEqual(ctypes.sizeof(macsys._Statfs64), 2168)
        self.assertEqual(macsys._IFM_HDR.size, 32)

    def test_red_solo_ethernet_y_wifi_sin_loopback(self):
        buf = (ifmsg(0x8863, macsys.IFT_ETHER, 1000, 500)              # en0
               + addr_msg()
               + ifmsg(0x8049 | macsys.IFF_LOOPBACK, 0x18, 9999, 9999)  # lo0
               + ifmsg(0x8051, 0x01, 7777, 7777)                        # utun0 (VPN)
               + ifmsg(0x8863, macsys.IFT_ETHER, 2 ** 40, 3))           # en1, > 4 GiB
        self.assertEqual(macsys.parse_iflist2(buf), (1000 + 2 ** 40, 503))

    def test_red_bufer_truncado_o_basura_no_rompe(self):
        good = ifmsg(0x8863, macsys.IFT_ETHER, 10, 20)
        self.assertEqual(macsys.parse_iflist2(good[:100]), (0, 0))
        self.assertEqual(macsys.parse_iflist2(b"\0\0\0\0" + good), (0, 0))  # msglen 0: para
        self.assertEqual(macsys.parse_iflist2(b""), (0, 0))

    def test_ioreg_plist(self):
        raw = plistlib.dumps(BATTERY_AS)
        self.assertEqual(macsys.parse_ioreg(raw)[0]["CycleCount"], 123)
        self.assertEqual(macsys.parse_ioreg(plistlib.dumps({"a": 1})), [{"a": 1}])
        for bad in (None, b"", b"no es xml", plistlib.dumps("texto")):
            self.assertEqual(macsys.parse_ioreg(bad), [])

    def test_ps(self):
        rows = macsys.parse_ps(PS_OUT)
        self.assertEqual(rows[0], (0, "kernel_task", 12.5, 0))
        self.assertEqual(rows[2], (500, "Google Chrome", 50.0, 204800))  # nombre con espacio
        self.assertEqual(len(rows), 4)  # «basura» descartada
        self.assertEqual(macsys.parse_ps("  7 0,5 10 /bin/zsh")[0][2], 0.5)  # coma decimal

    def test_busy_pct_con_vuelta_de_contador(self):
        prev = (0xFFFFFFF0, 0, 0xFFFFFF00, 0)
        now = (0x10, 0, 0x60, 0)  # user +32, idle +352
        self.assertAlmostEqual(macsys._busy_pct(prev, now), 32 / 384 * 100)
        self.assertIsNone(macsys._busy_pct(None, now))
        self.assertIsNone(macsys._busy_pct(now, now))


class Readers(unittest.TestCase):
    def setUp(self):
        self.api = FakeMacApi()

    def test_cpu_uso_total_y_por_nucleo_sin_temperaturas(self):
        r = macsys.MacCpuReader(self.api)
        self.api.tick += 1
        out = r.read()
        self.assertEqual([c["usage"] for c in out["core_grid"]], [50, 10])
        self.assertEqual(out["usage"], 30.0)
        self.assertEqual(out["model"], "Apple M2")
        self.assertEqual((out["avg"], out["package"], out["freq_ghz"]), (None, None, None))
        self.assertEqual(out["cores"], [])
        self.assertEqual(set(out), set(app._cpu_unavailable()))

    def test_cpu_intel_publica_frecuencia(self):
        self.api.sysctls.update({"machdep.cpu.brand_string": "Intel(R) Core(TM) i9-9880H",
                                 "hw.cpufrequency": 2_300_000_000})
        out = macsys.MacCpuReader(self.api).read()
        self.assertEqual(out["freq_ghz"], 2.3)
        self.assertEqual(out["core_grid"][0]["ghz"], 2.3)

    def test_cpu_si_la_api_falla_devuelve_none_no_ceros(self):
        self.api.fail.add("cpu_ticks")
        out = macsys.MacCpuReader(self.api).read()
        self.assertIsNone(out["usage"])
        self.assertEqual(out["core_grid"], [])

    def test_cpu_info_por_sysctl(self):
        info = macsys.MacCpuInfoReader(self.api).read()
        self.assertEqual((info["physical_cores"], info["performance_cores"],
                          info["efficiency_cores"]), (8, 4, 4))
        self.assertEqual(info["source"]["performance_cores"], "sysctl:hw.perflevel0.physicalcpu")
        self.assertIsNone(info["max_ghz"])
        info["source"]["model"] = "x"  # copias independientes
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
        # «/» (contenedor APFS entero) primero; sin Data/VM (nobrowse), devfs, USB chico ni red
        self.assertEqual([d["mount"] for d in out["disks"]], ["/", "/Volumes/Backup"])
        self.assertTrue(out["disks"][0]["system"])
        self.assertEqual(out["disks"][0]["percent"], 60)
        self.assertEqual((out["disks"][1]["label"], out["disks"][1]["fstype"]), ("Backup", "exfat"))
        self.assertEqual(out["uptime_h"], 2.0)
        self.assertEqual(len(out["load"]), 3)
        self.assertEqual(out["dmi"], {"board_vendor": "Apple", "board_name": "Mac14,2",
                                      "bios_version": None, "product_name": "Mac14,2"})
        self.assertEqual(set(out), set(app._sys_unavailable()))

    def test_sys_sin_memoria_ni_swap_es_none(self):
        self.api.fail.add("memory")
        self.api.swap = mock.Mock(side_effect=OSError("vm.swapusage"))
        out = macsys.MacSysReader(self.api).read()
        self.assertIsNone(out["ram_total_gb"])
        self.assertIsNone(out["swap_percent"])

    def test_sys_sin_archivos_de_swap(self):
        self.api.swap = lambda: (0, 0)
        out = macsys.MacSysReader(self.api).read()
        self.assertEqual(out["swap_total_gb"], 0.0)
        self.assertIsNone(out["swap_percent"])

    def test_bateria_apple_silicon_cargando(self):
        out = macsys.MacBatteryReader(self.api).read()
        self.assertEqual((out["capacity"], out["status"], out["on_ac"]), (76, "Charging", True))
        self.assertEqual(out["watts"], 20.0)  # 12,5 V * 1,6 A (InstantAmperage)
        self.assertEqual(out["cycle_count"], 123)
        self.assertEqual(out["health_percent"], 90)
        self.assertEqual((out["energy_full_wh"], out["energy_full_design_wh"],
                          out["energy_now_wh"]), (56.2, 62.5, 42.8))
        self.assertIsNone(out["charge_limit"])

    def test_bateria_intel_descargando_y_amperaje_negativo(self):
        out = macsys.battery_from_ioreg(BATTERY_INTEL_DISCHARGING)
        self.assertEqual((out["capacity"], out["status"], out["on_ac"]), (50, "Discharging", False))
        self.assertEqual(out["watts"], 11.4)
        self.assertEqual(out["health_percent"], 91)
        self.assertEqual(out["energy_now_wh"], 34.2)

    def test_bateria_llena_parada_y_sin_bateria(self):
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

    def test_gpu_intel_con_amd_prefiere_la_dedicada(self):
        act = macsys.gpu_from_ioreg(GPU_INTEL_AMD)
        self.assertEqual((act["vendor"], act["name"], act["util"], act["temp"], act["vram_used"]),
                         ("amd", "AMD Radeon Pro 5500M", 61.0, 66.0, 1024))

    def test_gpu_sin_modelo_usa_el_chip_y_sin_datos_es_none(self):
        rows = [{"IOClass": "AGXAcceleratorG13X",
                 "PerformanceStatistics": {"Device Utilization %": 3}}]
        self.assertEqual(macsys.gpu_from_ioreg(rows, "Apple M1 Pro")["name"], "Apple M1 Pro GPU")
        self.assertIsNone(macsys.gpu_from_ioreg([{"IOClass": "AGXAccelerator"}]))
        self.assertIsNone(macsys.MacGpuReader(self.api, enabled=False).read()["active"])
        vram = macsys.MacGpuReader.vram_processes({"vendor": "apple"})
        self.assertEqual((vram["available"], vram["reason_code"], vram["vendor"]),
                         (False, "no_nvidia", "apple"))

    def test_procesos_propios_con_libproc_y_ajenos_con_ps(self):
        clock = iter([0.0, 1.0])
        p = macsys.MacProcReader(self.api, clock=lambda: next(clock))
        p._ps.refresh_now()  # el ps real va en segundo plano; aquí, ya leído
        first = p.read()
        self.assertNotIn("python3", [r["name"] for r in first])  # sin base todavía
        self.api.tick += 1
        rows = p.read(top=10)
        ncpu = os.cpu_count() or 1
        by_name = {r["name"]: r for r in rows}
        self.assertAlmostEqual(by_name["python3"]["cpu_core"], 200.0, delta=0.2)
        self.assertAlmostEqual(by_name["python3"]["cpu"], 200.0 / ncpu, delta=0.2)
        self.assertEqual(by_name["kernel_task"]["cpu_core"], 12.5)  # pid 0, solo desde ps
        self.assertEqual(by_name["Google Chrome"]["mem_mb"], 200)
        self.assertIn("WindowServer", by_name)
        self.assertNotIn("Terminal", by_name)  # 0 % sin include_idle
        self.assertNotIn("idle-daemon", by_name)  # pid 200 no existe para libproc
        self.assertEqual(p.top_memory(1)[0], {"pid": 300, "name": "python3", "mem_mb": 3072})
        self.assertEqual(p.by_core(), {})

    def test_nombre_solo_se_pide_para_pids_nuevos(self):
        calls = []
        orig = self.api.process_name
        self.api.process_name = lambda pid: calls.append(pid) or orig(pid)
        p = macsys.MacProcReader(self.api)
        p.read()
        first = len(calls)
        p.read()
        self.assertEqual(len(calls), first)  # mismos pids: sin llamadas nuevas
        self.assertEqual(p.names[300], "python3")

    def test_procesos_sin_libproc_usa_solo_ps(self):
        self.api.pids = mock.Mock(side_effect=OSError("proc_listallpids"))
        p = macsys.MacProcReader(self.api)
        p._ps.refresh_now()
        names = [r["name"] for r in p.read(top=10, include_idle=True)]
        self.assertEqual(set(names), {"kernel_task", "WindowServer", "Google Chrome", "idle-daemon"})

    def test_ventiladores_y_vatios_no_expuestos(self):
        self.assertEqual(macsys.MacFanReader().read("performance"), [])
        self.assertFalse(macsys.MacPowerReader().available)
        self.assertIsNone(macsys.MacPowerReader().read_watts())
        self.assertEqual(set(macsys.MacFanReader.meta()), set(app._fan_meta_unavailable()))


class SimulatedMacTui(unittest.TestCase):
    """App completa con IS_MAC=True y la API falsa: sample(), la TUI a varios tamaños
    y el JSON del backend. No debe lanzar procesos ni leer /sys."""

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
            # nada de interfaces de Linux en macOS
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

    def test_sample_y_tui(self):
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
            self.assertNotIn("supergfxd", out)  # sin fila de modo GPU en macOS
            self.assertNotIn("LibreHardwareMonitor", out)
        out = self.render(state, a.t, 160, 50)
        self.assertIn("Apple M2", out)
        self.assertIn(na_mac, out)  # temperaturas/vatios: motivo honesto
        self.assertNotIn("enable-cpu-power.sh", out)

    def test_teclas_p_y_g_no_ejecutan_nada_en_macos(self):
        a = self.make_app()
        state = a.sample()
        for key in ("p", "g"):
            self.assertTrue(a.handle_key(key, state))
            self.assertEqual(a.message, Translator("es")("unsupported_os"))

    def test_vistas_de_detalle_no_rompen(self):
        a = self.make_app()
        state = a.sample()
        for key in ("i", "u", "s", "l", "h", "v"):
            a.handle_key(key, state)
            state.update(detail_view=a.detail_view, help_visible=a.help_visible,
                         events_visible=a.events_visible, drivers=None,
                         long_history=state.get("long_history"))
            self.assertIn("ROG MONITOR", self.render(state, a.t, 120, 40))
            a.handle_key(key, state)

    def test_json_del_backend_sigue_el_contrato(self):
        a = self.make_app()
        data = json.loads(a.snapshot_json())
        self.assertNotIn("os", data)  # dato de la TUI, no del contrato schema 1
        self.assertEqual(data["schema"], 1)
        self.assertEqual(data["sys"]["dmi"]["product_name"], "Mac14,2")
        self.assertEqual(data["procs_vram"]["reason_code"], "no_nvidia")


class Cli(unittest.TestCase):
    def test_desktop_en_macos_explica_y_sale_con_2(self):
        err = io.StringIO()
        with mock.patch.object(cli, "IS_MAC", True), mock.patch.object(cli, "IS_WINDOWS", False), \
                mock.patch("sys.stderr", err), \
                mock.patch("subprocess.Popen", side_effect=AssertionError("Popen")):
            self.assertEqual(cli.main(["--desktop"]), 2)
        self.assertIn("python3 -m rog_monitor", err.getvalue())

    def test_procs_all_usa_libproc_y_ps(self):
        out = io.StringIO()
        with mock.patch.object(cli, "IS_MAC", True), mock.patch.object(cli, "IS_WINDOWS", False), \
                mock.patch.object(macsys, "MacApi", FakeMacApi), \
                mock.patch("time.sleep"), mock.patch("sys.stdout", out):
            self.assertEqual(cli.main(["--procs-all"]), 0)
        data = json.loads(out.getvalue())
        self.assertEqual(data["count"], len(data["procs"]))
        self.assertIn("Terminal", [r["name"] for r in data["procs"]])  # include_idle


class Strings(unittest.TestCase):
    def test_clave_nueva_en_todos_los_idiomas(self):
        for lang in STRINGS:
            self.assertTrue(STRINGS[lang].get("na_sensor_mac"), lang)


if __name__ == "__main__":
    unittest.main()
