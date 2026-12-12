"""TUI en Windows, simulada: lectores de winsys.py con una WinAPI falsa.

Corre en cualquier sistema. La prueba contra la WinAPI real está en
tests/test_winsys_live.py y solo corre en Windows (job de CI windows-latest).
"""

import copy
import ctypes
import io
import os
import tempfile
import types
import unittest
from collections import namedtuple
from pathlib import Path
from unittest import mock

from rich.console import Console

from rog_monitor import app, config, keys, ui, winsys
from rog_monitor.i18n import STRINGS, Translator

try:
    from tests.test_app_orchestration import FakeConfig
except ImportError:  # unittest discover -s tests
    from test_app_orchestration import FakeConfig

Usage = namedtuple("Usage", "total used free")
GB = 1024 ** 3


class FakeApi:
    """Misma interfaz que winsys.WinApi, con contadores que avanzan por llamada."""

    def __init__(self):
        self.tick = 0
        self.battery = {"ac": 1, "flag": 8, "percent": 76, "life_s": 0xFFFFFFFF}
        self.fail = set()

    def _maybe_fail(self, name):
        if name in self.fail:
            raise OSError(name)

    def system_times(self):
        self._maybe_fail("system_times")
        self.tick += 1
        # cada llamada: 1000 unidades de kernel+user, 750 idle -> 25 % ocupado
        t = self.tick
        return 750 * t, 600 * t, 400 * t  # idle, kernel (incluye idle), user

    def per_cpu_times(self):
        t = self.tick
        return [(500 * t, 600 * t, 400 * t), (900 * t, 950 * t, 50 * t)]  # 50 % y 10 %

    def cpu_mhz(self):
        return [3400, 2600]

    def cpu_name(self):
        return "13th Gen Intel(R) Core(TM) i7-13650HX"

    def bios(self):
        return {"SystemManufacturer": "ASUSTeK COMPUTER INC.",
                "SystemProductName": "ROG Strix G614JV", "BaseBoardManufacturer": "ASUSTeK",
                "BaseBoardProduct": "G614JV", "BIOSVersion": "G614JV.330"}

    def memory(self):
        self._maybe_fail("memory")
        return {"total_phys": 32 * GB, "avail_phys": 20 * GB,
                "total_page": 40 * GB, "avail_page": 26 * GB}

    def power_status(self):
        return dict(self.battery)

    def uptime_s(self):
        return 7200.0

    def fixed_drives(self):
        return [{"root": "D:\\", "label": "Juegos", "fstype": "ntfs"},
                {"root": "C:\\", "label": "", "fstype": "ntfs"},
                {"root": "E:\\", "label": "EFI", "fstype": "fat32"}]

    def net_bytes(self):
        return 1_000_000 * self.tick, 250_000 * self.tick

    def processes(self):
        return [(0, "[System Process]"), (4, "System"), (1200, "game.exe"),
                (2400, "explorer.exe"), (3600, "idle.exe")]

    def process_stats(self, pid):
        t = self.tick
        return {1200: (20_000_000 * t, 3 * GB), 2400: (1_000_000 * t, 200 * 1024 ** 2),
                3600: (0, 50 * 1024 ** 2)}.get(pid)


def usage(root):
    return {"C:\\": Usage(512e9, 300e9, 212e9), "D:\\": Usage(2000e9, 1200e9, 800e9),
            "E:\\": Usage(0.3e9, 0.1e9, 0.2e9)}[root]


LHM_TREE = {
    "Text": "Sensor", "Children": [{
        "Text": "DESKTOP", "Children": [
            {"Text": "13th Gen Intel Core i7-13650HX", "ImageURL": "images_icon/cpu.png",
             "Children": [
                 {"Text": "Temperatures", "Children": [
                     {"Text": "Core #1", "Value": "61,0 °C", "SensorId": "/intelcpu/0/temperature/0",
                      "Type": "Temperature"},
                     {"Text": "Core #2", "Value": "67,0 °C", "SensorId": "/intelcpu/0/temperature/1",
                      "Type": "Temperature"},
                     {"Text": "CPU Package", "Value": "70,0 °C",
                      "SensorId": "/intelcpu/0/temperature/14", "Type": "Temperature"},
                     {"Text": "Core #1 Distance to TjMax", "Value": "39,0 °C",
                      "SensorId": "/intelcpu/0/temperature/20", "Type": "Temperature"}]},
                 {"Text": "Powers", "Children": [
                     {"Text": "CPU Package", "Value": "45,3 W", "SensorId": "/intelcpu/0/power/0",
                      "Type": "Power"}]}]},
            {"Text": "NVIDIA GeForce RTX 4060 Laptop GPU", "ImageURL": "images_icon/nvidia.png",
             "Children": [{"Text": "Temperatures", "Children": [
                 {"Text": "GPU Core", "Value": "58.0 °C"}]},  # versión vieja: sin SensorId/Type
                 {"Text": "Load", "Children": [{"Text": "GPU Core", "Value": "41.0 %"}]}]},
            {"Text": "Samsung SSD 990 PRO", "ImageURL": "images_icon/hdd.png", "Children": [
                {"Text": "Temperatures", "Children": [
                    {"Text": "Composite Temperature", "Value": "44 °C", "SensorId": "/nvme/0/temperature/0",
                     "Type": "Temperature"},
                    {"Text": "Temperature 2", "Value": "51 °C", "SensorId": "/nvme/0/temperature/1",
                     "Type": "Temperature"}]}]},
            {"Text": "WD Black SN770", "ImageURL": "images_icon/hdd.png", "Children": [
                {"Text": "Temperatures", "Children": [
                    {"Text": "Temperature", "Value": "39 °C", "SensorId": "/nvme/1/temperature/0",
                     "Type": "Temperature"}]}]},
            {"Text": "ASUS Mainboard", "ImageURL": "images_icon/mainboard.png", "Children": [
                {"Text": "Fans", "Children": [
                    {"Text": "CPU Fan", "Value": "3400 RPM", "SensorId": "/lpc/nct/fan/0",
                     "Type": "Fan"}]}]},
        ]}]}


class FakeLhm(winsys.LhmSource):
    def __init__(self, tree=LHM_TREE):
        self._rows = winsys.parse_lhm(tree) if tree else []
        self.url = "fake"

    def sensors(self):
        return self._rows


class Structures(unittest.TestCase):
    def test_tamanos_iguales_a_los_de_windows_x64(self):
        self.assertEqual(ctypes.sizeof(winsys._IfRow2), 1352)
        self.assertEqual(winsys._IfRow2.InOctets.offset, 1208)
        self.assertEqual(winsys._IfRow2.OutOctets.offset, 1280)
        self.assertEqual(ctypes.sizeof(winsys._ProcPerf), 48)
        self.assertEqual(ctypes.sizeof(winsys._MemoryStatusEx), 64)
        self.assertEqual(ctypes.sizeof(winsys._PowerStatus), 12)
        self.assertEqual(ctypes.sizeof(winsys._ProcPower), 24)
        if ctypes.sizeof(ctypes.c_void_p) == 8:
            self.assertEqual(ctypes.sizeof(winsys._ProcessEntry32W), 568)
            self.assertEqual(ctypes.sizeof(winsys._ProcMemCounters), 72)

    def test_wstr(self):
        arr = (ctypes.c_uint16 * 8)(*map(ord, "café"), 0, 65, 66)
        self.assertEqual(winsys._wstr(arr), "café")

    def test_red_solo_cuenta_interfaces_de_hardware(self):
        rows = []
        for typ, flags, rx, tx in ((6, 0x01, 100, 10),      # Ethernet real
                                   (71, 0x01, 1000, 200),   # Wi-Fi real
                                   (71, 0x03, 1000, 200),   # capa de filtro del mismo Wi-Fi
                                   (24, 0x00, 5000, 5000),  # loopback
                                   (131, 0x00, 77, 77)):    # túnel / virtual
            r = winsys._IfRow2()
            r.Type, r.Flags, r.InOctets, r.OutOctets = typ, flags, rx, tx
            rows.append(r)
        self.assertEqual(winsys.sum_if_octets(rows), (1100, 210))


class Keys(unittest.TestCase):
    def test_flechas_y_teclas_especiales_se_descartan(self):
        self.assertEqual(keys._parse(keys._win_bytes("h\xe0Hq\x00;é")), (["h", "q"], b""))

    def test_esc_solitario_queda_pendiente_para_get(self):
        self.assertEqual(keys._parse(keys._win_bytes("\x1b")), ([], b"\x1b"))

    def test_ctrl_c_es_keyboardinterrupt(self):
        with self.assertRaises(KeyboardInterrupt):
            keys._win_bytes("a\x03")

    def test_keyreader_con_msvcrt_falso(self):
        queue = list("h\xe0Kv")
        fake = types.SimpleNamespace(kbhit=lambda: bool(queue), getwch=lambda: queue.pop(0))
        with mock.patch.object(keys, "msvcrt", fake), mock.patch.object(keys, "termios", None), \
                mock.patch.object(keys.sys, "stdin", mock.Mock(isatty=lambda: True)):
            with keys.KeyReader() as kr:
                self.assertEqual([kr.get(0.01), kr.get(0.01), kr.get(0.01)], ["h", "v", None])


class Lhm(unittest.TestCase):
    def test_parse_con_y_sin_sensorid(self):
        rows = winsys.parse_lhm(LHM_TREE)
        gpu = [r for r in rows if r["kind"] == "gpu"]
        self.assertEqual({(r["type"], r["value"]) for r in gpu}, {("Temperature", 58.0), ("Load", 41.0)})
        self.assertIn({"kind": "cpu", "hw": "13th Gen Intel Core i7-13650HX", "type": "Power",
                       "name": "CPU Package", "value": 45.3, "sid": "/intelcpu/0/power/0"}, rows)

    def test_valores_raros_no_rompen(self):
        self.assertEqual(winsys.parse_lhm({"Children": [{"Text": "x", "Value": "-"}]}), [])
        self.assertEqual(winsys.parse_lhm(None), [])
        self.assertIsNone(winsys._value("abc °C"))

    def test_sin_servidor_no_hay_sensores_y_no_bloquea(self):
        src = winsys.LhmSource(url="http://127.0.0.1:9/data.json", fetch=lambda url: None)
        self.assertEqual(src.sensors(), [])
        self.assertEqual(winsys.LhmSource(url="").sensors(), [])  # desactivado


class Readers(unittest.TestCase):
    def setUp(self):
        self.api = FakeApi()

    def test_cpu_uso_total_por_nucleo_y_temperaturas_de_lhm(self):
        r = winsys.WinCpuReader(self.api, FakeLhm())
        out = r.read()
        self.assertEqual(out["usage"], 25.0)
        self.assertEqual([c["usage"] for c in out["core_grid"]], [50, 10])
        self.assertEqual(out["core_grid"][0]["ghz"], 3.4)
        self.assertEqual(out["cores"], [61.0, 67.0])  # sin "Distance to TjMax"
        self.assertEqual((out["package"], out["avg"], out["max"]), (70.0, 64.0, 67.0))
        self.assertEqual(out["freq_ghz"], 3.0)
        self.assertEqual(set(out), set(app._cpu_unavailable()))

    def test_cpu_sin_lhm_temperaturas_none(self):
        out = winsys.WinCpuReader(self.api, FakeLhm(tree=None)).read()
        self.assertEqual((out["avg"], out["package"], out["hot90"]), (None, None, None))
        self.assertIsNotNone(out["usage"])

    def test_cpu_si_la_api_falla_devuelve_none_no_ceros(self):
        self.api.fail.add("system_times")
        out = winsys.WinCpuReader(self.api, None).read()
        self.assertIsNone(out["usage"])

    def test_sys_ram_paginacion_red_discos(self):
        sysr = winsys.WinSysReader(self.api, FakeLhm(), disk_usage=usage)
        sysr._net_ts -= 1.0  # un segundo de base
        self.api.tick += 1
        with mock.patch.dict(os.environ, {"SystemDrive": "C:"}):
            sysr._system_drive = "C:\\"
            out = sysr.read()
        self.assertEqual(out["ram_total_gb"], 32.0)
        self.assertEqual((out["ram_used_gb"], out["ram_percent"]), (12.0, 38))
        self.assertEqual((out["swap_total_gb"], out["swap_used_gb"], out["swap_percent"]),
                         (8.0, 2.0, 25))
        self.assertAlmostEqual(out["rx_mbps"], 8.0, delta=0.5)
        self.assertEqual([d["mount"] for d in out["disks"]], ["C:\\", "D:\\"])  # EFI chica fuera
        self.assertTrue(out["disks"][0]["system"])
        self.assertEqual(out["disks"][1]["label"], "D: Juegos")
        self.assertEqual(out["nvme_temps"], [44.0, 39.0])  # una por disco
        self.assertEqual(out["dmi"]["product_name"], "ROG Strix G614JV")
        self.assertIsNone(out["load"])
        self.assertEqual(out["uptime_h"], 2.0)
        self.assertEqual(set(out), set(app._sys_unavailable()))

    def test_sys_sin_memoria_es_none(self):
        self.api.fail.add("memory")
        out = winsys.WinSysReader(self.api, None, disk_usage=usage).read()
        self.assertIsNone(out["ram_total_gb"])
        self.assertIsNone(out["swap_percent"])

    def test_bateria(self):
        b = winsys.WinBatteryReader(self.api)
        self.assertEqual((b.read()["capacity"], b.read()["status"], b.read()["on_ac"]),
                         (76, "Charging", True))
        self.api.battery = {"ac": 0, "flag": 0, "percent": 40, "life_s": 3600}
        self.assertEqual((b.read()["status"], b.read()["on_ac"]), ("Discharging", False))
        self.api.battery = {"ac": 1, "flag": 128, "percent": 255, "life_s": 0}
        self.assertIsNone(b.read())  # escritorio sin batería

    def test_procesos_cpu_y_memoria(self):
        clock = iter([0.0, 1.0])
        p = winsys.WinProcReader(self.api, clock=lambda: next(clock))
        self.assertEqual(p.read(), [])  # sin base todavía
        self.api.tick += 1
        rows = p.read(top=5)
        ncpu = os.cpu_count() or 1
        self.assertEqual(rows[0]["name"], "game")
        self.assertAlmostEqual(rows[0]["cpu_core"], 200.0, delta=0.2)  # 2 s de CPU en 1 s
        self.assertAlmostEqual(rows[0]["cpu"], 200.0 / ncpu, delta=0.2)
        self.assertNotIn("idle", [r["name"] for r in rows])  # 0 % sin include_idle
        self.assertEqual(p.top_memory(2)[0], {"pid": 1200, "name": "game", "mem_mb": 3072})
        self.assertEqual(p.by_core(), {})

    def test_ventiladores_y_vatios_solo_lectura(self):
        lhm = FakeLhm()
        self.assertEqual(winsys.WinFanReader(lhm).read(),
                         [{"label": "CPU Fan", "rpm": 3400, "percent": None}])
        power = winsys.WinPowerReader(lhm)
        self.assertTrue(power.available)
        self.assertEqual(power.read_watts(), 45.3)
        self.assertFalse(winsys.WinPowerReader(FakeLhm(tree=None)).available)

    def test_gpu_sin_nvml_usa_lhm(self):
        base = mock.Mock(enabled=True)
        base.read.return_value = {"mode": None, "pending": None, "pending_action": None,
                                  "supported": [], "active": None}
        out = winsys.WinGpuReader(base, FakeLhm()).read()["active"]
        self.assertEqual((out["vendor"], out["temp"], out["util"]), ("nvidia", 58.0, 41.0))

    def test_gpu_nvml_sin_temperatura_la_completa_lhm(self):
        base = mock.Mock(enabled=True)
        base.read.return_value = {"active": {"vendor": "nvidia", "temp": None, "util": 5.0}}
        self.assertEqual(winsys.WinGpuReader(base, FakeLhm()).read()["active"]["temp"], 58.0)


class SimulatedWindowsTui(unittest.TestCase):
    """App completa con IS_WINDOWS=True y la WinAPI falsa: sample(), la TUI a varios
    tamaños y el JSON del backend."""

    def make_app(self, lhm=True):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        patches = [
            mock.patch.object(app, "IS_WINDOWS", True),
            mock.patch.object(winsys, "WinApi", FakeApi),
            mock.patch.object(winsys, "LhmSource", lambda: FakeLhm(LHM_TREE if lhm else None)),
            mock.patch.object(app, "Config", lambda: FakeConfig(**dict(copy.deepcopy(config.DEFAULTS), lang="es", notifications=False))),
            mock.patch.object(app, "ERROR_LOG", Path(tmp.name) / "error.log"),
            mock.patch("shutil.disk_usage", usage),
            # la GPU base no debe lanzar nvidia-smi ni cargar NVML en la prueba
            mock.patch.object(app.GpuReader, "read", return_value={
                "mode": None, "pending": None, "pending_action": None, "supported": [],
                "active": None}),
            mock.patch.object(app.GpuReader, "vram_processes", return_value={
                "available": False, "reason": "", "reason_code": "no_nvidia", "vendor": None,
                "procs": []}),
            mock.patch.object(app, "GpuInfoReader", lambda enabled=True: mock.Mock(read=dict)),
            mock.patch.object(app, "CpuInfoReader", lambda: mock.Mock(read=dict)),
            mock.patch("subprocess.run", side_effect=AssertionError("proceso externo")),
            mock.patch("subprocess.Popen", side_effect=AssertionError("proceso externo")),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        return app.App(types.SimpleNamespace(theme=None, lang="es", interval=None, no_gpu=False))

    def render(self, state, t, width, height):
        console = Console(file=io.StringIO(), width=width, height=height, color_system=None,
                          legacy_windows=False)
        console.print(ui.build(state, t, width, height))
        return console.file.getvalue()

    def test_sample_y_tui_con_lhm(self):
        a = self.make_app()
        self.assertIsInstance(a.cpu, winsys.WinCpuReader)
        a.sample()
        a.cpu.api.tick += 1
        state = a.sample()
        self.assertEqual(state["os"], "windows")
        self.assertFalse(app.ERROR_LOG.exists(), app.ERROR_LOG.read_text() if app.ERROR_LOG.exists() else "")
        self.assertIsNone(state["asus_profile"])
        self.assertEqual(state["cpu_watts"], 45.3)
        self.assertEqual(state["gpu"]["active"]["temp"], 58.0)
        for w, h in ((60, 20), (100, 30), (160, 50)):
            out = self.render(state, a.t, w, h)
            self.assertIn("ROG MONITOR", out)
            self.assertNotIn("None", out)
            self.assertNotIn("supergfxd", out)  # sin fila de modo GPU en Windows
        out = self.render(state, a.t, 160, 50)
        self.assertIn("C:", out)
        self.assertIn("70", out)  # paquete de CPU

    def test_sin_lhm_explica_como_ver_temperaturas(self):
        a = self.make_app(lhm=False)
        state = a.sample()
        self.assertFalse(state["rapl_available"])
        out = self.render(state, a.t, 160, 50)
        self.assertIn("LibreHardwareMonitor", out)
        self.assertNotIn("enable-cpu-power.sh", out)

    def test_teclas_p_y_g_no_ejecutan_nada_en_windows(self):
        a = self.make_app()
        state = a.sample()
        for key in ("p", "g"):
            self.assertTrue(a.handle_key(key, state))
            self.assertEqual(a.message, Translator("es")("unsupported_os"))

    def test_json_del_backend_sigue_el_contrato(self):
        import json
        a = self.make_app()
        data = json.loads(a.snapshot_json())
        self.assertNotIn("os", data)  # dato de la TUI, no del contrato schema 1
        self.assertEqual(data["schema"], 1)


class Strings(unittest.TestCase):
    def test_claves_nuevas_en_todos_los_idiomas(self):
        for lang in STRINGS:
            for key in ("unsupported_os", "na_sensor_win", "platform_profile"):
                self.assertTrue(STRINGS[lang].get(key), (lang, key))


if __name__ == "__main__":
    unittest.main()
