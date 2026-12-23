"""Main application loop: sample sensors, render dashboard, handle keys."""

import json
import os
import queue
import signal
import sys
import threading
import time
import traceback

from rich.console import Console
from rich.live import Live

from . import actions, history_store, hwmon, tui_disk, tui_procs, tui_settings, tui_update, ui
from .alerts import AlertEngine
from .aura import AuraManager
from .config import DATA_DIR, Config
from .cpu import CpuReader
from .fans import FanReader
from .fps import read_fps, read_fps_low1
from .gpu import GpuReader
from .history import Series
from .i18n import Translator
from .incidents import start as start_incidents
from .keys import DOWN, ESC, MOUSE, UP, KeyReader, mouse_event
from .last_shutdown import LastShutdown
from .osinfo import IS_MAC, IS_WINDOWS
from .power import BatteryReader, RaplReader, asus_profile, ppd_profile
from .power_control import PowerControl
from .procs import ProcReader, cmdline as proc_cmdline, detail as proc_detail
from .cpu_info import CpuInfoReader
from .gpu_info import GpuInfoReader
from .provenance import ProvenanceReader
from .cached import Cached
from .drivers import DriverInventory
from .memory_info import BLANK
from .platform_profile import PlatformProfileReader
from .sysinfo import SysReader

THEME_CYCLE = list(ui.THEMES)
ERROR_LOG = DATA_DIR / "error.log"
# El escritorio muestra los procesos que quepan en su bloque (hasta PROCS_TOP); la TUI, 5.
PROCS_TOP = 25
BOUND_KEYS = frozenset("qhvtpgefiulsdcwo[]")  # keys with an action; any other key is ignored
EVENT_FILTERS = ("all", "warn", "crit")  # filtro de severidad del panel de eventos (f)
LONG_HISTORY_TTL = 60.0  # s: the 24 h view (key l) re-reads SQLite at most once a minute


def _next_deadline(prev: float, interval: float, now: float) -> float:
    """Cadencia por reloj monotónico (F3-07): el tiempo de muestreo se descuenta del
    sleep en vez de sumarse. Si una muestra se pasó de un periodo entero, no se
    recupera en ráfaga: se reancla en `now`."""
    nxt = prev + interval
    return nxt if nxt > now else now + interval


def _os_name() -> str:
    """"linux", "windows" or "macos". Evaluated on every call (the tests simulate the OS
    by patching IS_WINDOWS / IS_MAC in this module)."""
    return "windows" if IS_WINDOWS else "macos" if IS_MAC else "linux"


APP_TITLE = "Rog-Monitor"  # terminal window/tab title and Linux process name while the TUI runs


def name_terminal(console, title: str = APP_TITLE):
    """Shows `title` instead of "python" in the terminal's window or tab while the TUI
    runs: the window title (OSC 2, saved and restored with the xterm title stack) and, on
    Linux, the process name that tabs such as Konsole's show. Returns the undo."""
    saved = False
    if console.is_terminal and sys.stdout.isatty():
        try:
            sys.stdout.write("\x1b[22;0t")  # push the current title
            sys.stdout.flush()
            saved = True
            console.set_window_title(title)
        except (OSError, ValueError):
            pass
    if IS_WINDOWS:
        try:
            import ctypes
            ctypes.windll.kernel32.SetConsoleTitleW(title)
        except (AttributeError, OSError):
            pass
    elif not IS_MAC:
        try:
            import ctypes
            libc = ctypes.CDLL(None, use_errno=True)
            libc.prctl(15, title.encode()[:15], 0, 0, 0)  # PR_SET_NAME: /proc/self/comm
        except (AttributeError, OSError):
            pass

    def restore():
        if saved:
            try:
                sys.stdout.write("\x1b[23;0t")  # pop: the title from before
                sys.stdout.flush()
            except (OSError, ValueError):
                pass

    return restore


def _gib(v):
    return None if v is None else round(v, 2)


# Valores de "lector no disponible" (N-DEF-03). Misma forma y tipos que devuelven los
# lectores y que fija tests/test_contract.py (huecos = None / listas vacías): si un
# lector lanza, solo su campo queda así y el resto del snapshot sale normal.
def _cpu_unavailable() -> dict:
    return {
        "model": None, "cores": [], "core_grid": [],
        "usage": None, "iowait": None, "steal": None,
        "avg": None, "max": None, "min": None, "package": None, "hot90": None,
        "freq_ghz": None, "governor": None, "driver": None, "epp": None,
        "throttle_count": None, "throttle_ms": None, "throttle_delta": 0,
        "throttle_ms_delta": 0, "throttled_now": False,
    }


def _gpu_unavailable() -> dict:
    return {"mode": None, "pending": None, "pending_action": None,
            "supported": [], "active": None, "igpu": None}


def _sys_unavailable() -> dict:
    return {
        "ram_total_gb": None, "ram_used_gb": None, "ram_percent": None,
        "ram_available_gb": None, "ram_buffers_gb": None, "ram_cached_gb": None,
        "swap_used_gb": None, "swap_total_gb": None, "swap_percent": None,
        "rx_mbps": None, "tx_mbps": None,
        "disks": [], "disk_io": [], "nvme_temps": [], "smart_block_devices": [],
        "load": None, "uptime_s": None, "uptime_h": None, "dmi": {}, "trim": None, **BLANK,
    }


def _fan_meta_unavailable() -> dict:
    return {"schema_version": None, "active_profile": None,
            "guardian": {"mode": None, "running": False}}


def _vram_unavailable() -> dict:
    return {"available": False, "reason": "lector no disponible",
            "reason_code": "reader_unavailable", "vendor": None, "procs": []}


class App:
    def __init__(self, args):
        self.config = Config()
        if args.theme:
            self.config.data["theme"] = args.theme
        if args.lang:
            self.config.data["lang"] = args.lang
        self.interval = args.interval or float(self.config["interval"])
        lang = self.config["lang"]
        self.t = Translator(None if lang == "auto" else lang)

        if IS_WINDOWS:
            self._init_windows_readers(args)
        elif IS_MAC:
            self._init_mac_readers(args)
        else:
            chips = hwmon.scan()
            self.cpu = CpuReader(chips)
            self.cpu_info = CpuInfoReader()
            self.gpu = GpuReader(chips, enabled=not args.no_gpu)
            self.gpu_info = GpuInfoReader(enabled=not args.no_gpu)
            self.fans = FanReader(chips, self.config)
            self.rapl = RaplReader()
            self.battery = BatteryReader()
            self.sensors = hwmon.SensorReader()
            self.sys = SysReader(chips)
            self.procs = ProcReader()
            self.aura = AuraManager()
            self.power = PowerControl(enabled=not args.no_gpu)
        self.provenance = ProvenanceReader()  # internal TTL: "My system" is low-frequency
        self.alerts = AlertEngine(self.config, self.t)
        self.platform_profile = PlatformProfileReader()
        # Driver inventory (TUI only, "d" view): slow (pacman/rpm/dpkg, pci.ids), in the
        # background and cached 300 s; it never goes into the JSON snapshot (the desktop app
        # asks for it on demand with rog_monitor.drivers --json).
        self.drivers = Cached(DriverInventory().read, ttl=300.0, sync_first=False)

        secs = int(self.config["history_seconds"])
        self.series = {
            "cpu_temp": Series(secs),
            "gpu_temp": Series(secs),
            "cpu_power": Series(secs),
            "gpu_power": Series(secs),
            # Uso en % (0-100) para compartir escala en las gráficas; huecos = None
            # (cpu.usage en la 1ª muestra; swap_percent sin swap).
            "cpu_usage": Series(secs),
            "ram_used": Series(secs),
            "swap_used": Series(secs),
            # GiB reales para graficar con eje 0..total (F2-03/04) y uso de GPU en %.
            "ram_gb": Series(secs),
            "swap_gb": Series(secs),
            "gpu_util": Series(secs),
        }
        self.theme = self.config["theme"]
        hidden = self.config.data.get("tui_panels_hidden")
        self.panels_hidden = {p for p in hidden if p in tui_settings.HIDEABLE_PANELS} \
            if isinstance(hidden, list) else set()
        self.detail_view = None
        self.detail_page = 0
        self.help_visible = False
        self.events_visible = False
        self.events_filter = "all"
        self.message = ""
        self._message_until = 0.0
        self._gpu_thread: threading.Thread | None = None
        self._gpu_results: queue.Queue = queue.Queue()
        self._profile_thread: threading.Thread | None = None
        self._profile_results: queue.Queue = queue.Queue()
        # Settings mode (key c): system changes run in a worker, results drained per tick
        self.settings = tui_settings.SettingsMode()
        # Disk space view (key w): read-only scan in a background thread
        self.disk = tui_disk.DiskMode()
        # Process view (key o): every process, by CPU or RAM; the detail reads /proc (Linux)
        linux = _os_name() == "linux"
        self.procview = tui_procs.ProcView(proc_detail if linux else None,
                                           proc_cmdline if linux else None)
        self._procs_last: dict | None = None
        self._settings_thread: threading.Thread | None = None
        self._settings_results: queue.Queue = queue.Queue()
        self._resized = False  # bandera para SIGWINCH
        self._reader_errors: set[str] = set()  # lectores que fallan ahora (log único)
        # Persistent history: opened only in the long loops (run / run_json stream).
        self.history: history_store.HistoryStore | None = None
        self._long_history = None
        self._long_history_at = 0.0
        # Update offer (TUI only): checked once in the background when the TUI starts.
        self.update_offer: dict | None = None
        self.update_busy = False
        self._update_thread: threading.Thread | None = None
        self._update_results: queue.Queue = queue.Queue()

    def _init_windows_readers(self, args) -> None:
        """Windows: read-only. CPU/RAM/disks/network/battery/processes through WinAPI, NVIDIA
        GPU through NVML (as on Linux) and, if LibreHardwareMonitor is open with its
        web server, temperatures, CPU watts and RPM. No profiles, Aura or
        power control: those features depend on Linux interfaces."""
        from . import winsys

        api = winsys.WinApi()
        sensors = winsys.LhmSource()
        self.cpu = winsys.WinCpuReader(api, sensors)
        self.cpu_info = CpuInfoReader()
        self.gpu = winsys.WinGpuReader(GpuReader({}, enabled=not args.no_gpu), sensors)
        self.gpu_info = GpuInfoReader(enabled=not args.no_gpu)
        self.fans = winsys.WinFanReader(sensors)
        self.rapl = winsys.WinPowerReader(sensors)
        self.battery = winsys.WinBatteryReader(api)
        self.sys = winsys.WinSysReader(api, sensors)
        self.procs = winsys.WinProcReader(api)
        self.aura = winsys.NoAura()
        self.power = winsys.NoPowerControl()

    def _init_mac_readers(self, args) -> None:
        """macOS: read-only. CPU/RAM/swap/network/disks/processes through libSystem (ctypes),
        battery and GPU usage from the IOKit registry (ioreg, cached). Temperatures,
        fans and CPU watts need root (powermetrics) or the SMC: they are not read.
        No profiles, Aura or power control (those are Linux interfaces)."""
        from . import macsys, winsys

        api = macsys.MacApi()
        self.cpu = macsys.MacCpuReader(api)
        self.cpu_info = macsys.MacCpuInfoReader(api)
        self.gpu = macsys.MacGpuReader(api, enabled=not args.no_gpu)
        self.gpu_info = GpuInfoReader(enabled=not args.no_gpu)
        self.fans = macsys.MacFanReader()
        self.rapl = macsys.MacPowerReader()
        self.battery = macsys.MacBatteryReader(api)
        self.sys = macsys.MacSysReader(api)
        self.procs = macsys.MacProcReader(api)
        self.aura = winsys.NoAura()
        self.power = winsys.NoPowerControl()

    def flash(self, message: str, seconds: float = 5) -> None:
        self.message = message
        self._message_until = time.monotonic() + seconds

    def _log_error(self, what: str = "") -> None:
        try:
            ERROR_LOG.parent.mkdir(parents=True, exist_ok=True)
            with open(ERROR_LOG, "a") as fh:
                fh.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')}"
                         f"{' [' + what + ']' if what else ''}\n")
                traceback.print_exc(file=fh)
        except OSError:
            pass
        self.flash(self.t("internal_error", path=str(ERROR_LOG)))

    def _safe(self, name: str, read, fallback):
        """Ejecuta un lector aislado (N-DEF-03): si lanza, el campo queda con su valor
        de «no disponible» (`fallback` o su fábrica) y el tick sigue. El fallo se
        registra una vez por racha (sin spam por tick); al recuperarse se rearma."""
        try:
            value = read()
        except Exception:
            if name not in self._reader_errors:
                self._reader_errors.add(name)
                self._log_error(f"lector {name}")
            return fallback() if callable(fallback) else fallback
        self._reader_errors.discard(name)
        return value

    def _start_history(self) -> None:
        """Opens the SQLite history if config.history.enabled. Never raises.

        A real Config always has the `history` dict (DEFAULTS); without it (fakes) nothing is opened."""
        hist = getattr(self, "config", None) and self.config.get("history")
        if not isinstance(hist, dict) or not hist.get("enabled", True):
            return
        try:
            self.history = history_store.HistoryStore(
                retention_days=hist.get("retention_days", history_store.DEFAULT_RETENTION_DAYS),
                warn=self._log_line)
        except Exception:
            self.history = None

    def _stop_history(self) -> None:
        store, self.history = getattr(self, "history", None), None
        if store is not None:
            try:
                store.close()
            except Exception:
                pass

    def _log_line(self, text: str) -> None:
        """One line in error.log, no on-screen notice (silent degradation)."""
        try:
            ERROR_LOG.parent.mkdir(parents=True, exist_ok=True)
            with open(ERROR_LOG, "a") as fh:
                fh.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} {text}\n")
        except OSError:
            pass

    def _start_last_shutdown(self) -> None:
        """The black box; in the background, how the previous boot ended and the programs that crash."""
        config = getattr(self, "config", None)
        if config is None:
            return
        self._shutdown_events = queue.SimpleQueue()  # the alert list is only touched on the tick
        self.shutdown_box = LastShutdown(
            {"history": config.get("history"), "lang": self.t.lang},
            log=lambda *args, **kw: self._shutdown_events.put((args, kw)), os_name=_os_name())
        self._incidents_stop = start_incidents(self.shutdown_box)

    def _drain_last_shutdown(self) -> None:
        events = getattr(self, "_shutdown_events", None)
        while events is not None and not events.empty():
            args, kw = events.get()
            self.alerts.log(*args, **kw)

    def _stop_last_shutdown(self) -> None:
        stop = getattr(self, "_incidents_stop", None)
        if stop is not None:
            stop.set()
        box = getattr(self, "shutdown_box", None)
        if box is not None:
            box.close()

    def _record_history(self, cpu, active, sysd, fans, watts, battery=None) -> None:
        """Per-tick hook: only accumulates in memory (the store writes one row per minute)."""
        store = getattr(self, "history", None)
        if store is None:
            return
        try:
            store.add(history_store.tick_values(cpu, active, sysd, fans, watts), now=time.time(),
                      disks=history_store.disk_tick(sysd.get("disk_io")),
                      battery=history_store.battery_tick(battery))
        except Exception:
            # A history failure never takes down the tick: it is logged once and turned off.
            self.history = None
            self._log_line("history: unexpected error, history disabled\n"
                           + traceback.format_exc())

    def long_history(self, force: bool = False):
        """24 h summary for the TUI (key l), cached LONG_HISTORY_TTL seconds."""
        now = time.monotonic()
        cached = getattr(self, "_long_history", None)
        if force or cached is None or now - getattr(self, "_long_history_at", 0.0) >= LONG_HISTORY_TTL:
            hist = getattr(self, "config", None) and self.config.get("history")
            enabled = isinstance(hist, dict) and bool(hist.get("enabled", True))
            try:
                self._long_history = {**history_store.summary(points=240), "enabled": enabled}
            except Exception:
                self._long_history = {"ok": False, "rows": 0, "metrics": {}, "enabled": enabled}
            self._long_history_at = now
        return self._long_history

    def sample(self) -> dict:
        safe = self._safe
        cpu = safe("cpu", self.cpu.read, _cpu_unavailable)
        cpu["info"] = safe("cpu_info", self.cpu_info.read, dict)
        gpu = safe("gpu", self.gpu.read, _gpu_unavailable)
        gpu["info"] = safe("gpu_info", self.gpu_info.read, dict)
        os_name = _os_name()
        linux = os_name == "linux"  # profiles, FPS and provenance read Linux interfaces
        active_profile = safe("asus_profile", asus_profile, None) if linux else None
        fans = safe("fans", lambda: self.fans.read(active_profile), list)
        watts = safe("rapl", self.rapl.read_watts, None)

        self.series["cpu_temp"].push(cpu.get("avg"))
        self.series["cpu_power"].push(watts)
        active = gpu.get("active") or {}
        self.series["gpu_temp"].push(active.get("temp"))
        self.series["gpu_power"].push(active.get("power"))
        # una sola lectura por ciclo (deltas de red/disco)
        sysd = safe("sys", self.sys.read, _sys_unavailable)
        self.series["cpu_usage"].push(cpu.get("usage"))
        self.series["ram_used"].push(sysd.get("ram_percent"))
        self.series["swap_used"].push(sysd.get("swap_percent"))
        self.series["ram_gb"].push(_gib(sysd.get("ram_used_gb")))
        # sin swap -> hueco, no un 0 GiB falso
        self.series["swap_gb"].push(_gib(sysd.get("swap_used_gb")) if sysd.get("swap_total_gb") else None)
        self.series["gpu_util"].push(active.get("util"))

        battery = safe("battery", self.battery.read, None)
        self._record_history(cpu, active, sysd, fans, watts, battery)
        safe("alerts", lambda: self.alerts.check(cpu, gpu, fans, watts, sysd), None)
        safe("gpu_results", self._drain_gpu_results, None)
        safe("profile_results", self._drain_profile_results, None)
        safe("settings_results", self._drain_settings_results, None)
        safe("last_shutdown_event", self._drain_last_shutdown, None)
        if time.monotonic() > self._message_until:
            self.message = ""

        state = {
            "cpu": cpu,
            "gpu": gpu,
            "fans": fans,
            "fan_meta": safe("fan_meta", self.fans.meta, _fan_meta_unavailable),
            "cpu_watts": watts,
            "rapl_available": self.rapl.available,
            "os": os_name,
            "asus_profile": active_profile,
            "ppd_profile": safe("ppd_profile", ppd_profile, None) if linux else None,
            # Generic platform_profile (any vendor), read-only: choices and whether asus-wmi is present.
            "platform_profile": safe("platform_profile", self.platform_profile.read, None) if linux else None,
            "battery": battery,
            "sensors": safe("sensors", self.sensors.read, list) if linux else [],
            "sys": sysd,
            "procs": safe("procs", lambda: self.procs.read(top=PROCS_TOP), list),
            # Procesos agrupados por núcleo lógico (vista de detalle por núcleo,
            # cores.js). Aditivo y opcional; reusa el ciclo de read() de arriba.
            "procs_by_core": safe("procs_by_core", self.procs.by_core, dict),
            "procs_mem": safe("procs_mem", self.procs.top_memory, list),
            "procs_vram": safe("procs_vram", lambda: self.gpu.vram_processes(active),
                               _vram_unavailable),
            "aura": safe("aura", self.aura.snapshot, None),
            "power_control": safe("power_control", self.power.snapshot, None),
            "fps": safe("fps", read_fps, None) if linux else None,
            # 1% low from the same MangoHud log (additive; cached 2 s in fps.py)
            "fps_low1": safe("fps_low1", read_fps_low1, None) if linux else None,
            # "My system" (provenance): additive, cached (60 s / 10 min / 1 h)
            "provenance": safe("provenance", self.provenance.read, None) if linux else None,
            "series": self.series,
            "events": self.alerts.events,
            "limits": self.config["temp_colors"],
            "theme": self.theme,
            "detail_view": getattr(self, "detail_view", None),
            "detail_page": getattr(self, "detail_page", 0),
            "drivers": self._drivers_state(),
            "help_visible": self.help_visible,
            "events_visible": self.events_visible,
            "events_filter": self.events_filter,
            "message": self.message,
        }
        box = getattr(self, "shutdown_box", None)
        if box is not None:
            box.add(state)
            state["last_shutdown"] = box.report()
        if state["detail_view"] == "history":
            state["long_history"] = self.long_history()
        return state

    def _tui_sample(self) -> dict:
        """sample() plus the TUI-only screens (settings, update offer); never in the JSON snapshot."""
        self._safe("update_results", self._drain_update_results, None)
        state = self.sample()
        state["settings_view"] = self._settings_view()
        state["update_view"] = self._update_view()
        state["disk_view"] = self._disk_view()
        state["panels_hidden"] = sorted(getattr(self, "panels_hidden", ()))
        state["procs_view"] = self._procs_view(state)
        return state

    def _procs_view(self, state: dict):
        """What the process screen draws; None while it is closed."""
        view = getattr(self, "procview", None)
        if view is None or not view.is_open:
            self._procs_last = None
            return None
        last = getattr(self, "_procs_last", None)
        if last and last.get("page"):
            view.page = last["page"]  # rows that fit, as ui.build() measured them
        table = getattr(self.procs, "table", None)
        rows = self._safe("procs_table", table, None) if table is not None else None
        if not rows:
            rows = tui_procs.merge_rows(state.get("procs"), state.get("procs_mem"))
        view.set_rows(rows)
        self._procs_last = view.view()
        return self._procs_last

    def handle_mouse(self, key: str, state: dict) -> bool:
        """A click or a wheel turn (keys.MOUSE): the wheel scrolls the open list, a right
        click goes back, a left click does what the place it lands on stands for
        (ui.HITS: a key, a process row, a sort column)."""
        event = mouse_event(key)
        if event is None:
            return True
        kind, x, y = event
        view = getattr(self, "procview", None)
        if kind in ("up", "down"):
            if view is not None and view.is_open:
                view.move((-1 if kind == "up" else 1) * tui_procs.WHEEL_STEP)
                return True
            if getattr(self, "detail_view", None) in ("cpu", "gpu", "provenance", "drivers"):
                return self.handle_key("[" if kind == "up" else "]", state)
            return self.handle_key(UP if kind == "up" else DOWN, state)
        if kind == "right":
            return self.handle_key(ESC, state)
        for x0, y0, x1, y1, action in list(ui.HITS):
            if not (x0 <= x < x1 and y0 <= y < y1):
                continue
            what, _, arg = action.partition(":")
            if what == "key" and (arg in BOUND_KEYS or arg == ESC):
                return self.handle_key(arg, state)
            if view is not None and view.is_open:
                if what == "sort":
                    view.set_sort(arg)
                elif what == "row":
                    view.select(int(arg))
            break
        return True

    # --- update offer -------------------------------------------------------------
    def _start_update_check(self) -> None:
        """git fetch in a daemon thread; the offer shows up on a later tick."""
        if os.environ.get("ROG_MONITOR_NO_UPDATE_CHECK") or not tui_update.is_checkout():
            return
        # Only a person at a terminal can answer; scripts, pipes and tests never fetch.
        if not (sys.stdin.isatty() and sys.stdout.isatty()):
            return
        results = getattr(self, "_update_results", None)
        if results is None:
            return

        def worker():
            try:
                info = tui_update.check()
            except Exception:
                info = None
            results.put(("check", info))

        threading.Thread(target=worker, name="update-check", daemon=True).start()

    def _drain_update_results(self) -> None:
        t = self.t
        results = getattr(self, "_update_results", None)
        while results is not None:
            try:
                kind, result = results.get_nowait()
            except queue.Empty:
                return
            if kind == "check":
                if tui_update.should_offer(result):
                    self.update_offer = result
                continue
            self.update_busy = False
            self.update_offer = None
            if not result.get("ok"):
                self.flash(t("upd.failed", err=str(result.get("err", ""))[:80]), seconds=15)
                continue
            message = t("upd.done")
            if result.get("deps") == "failed":
                message += "  " + t("upd.deps_failed")
            if result.get("version_changed") and _os_name() == "linux":
                message += "  " + t("upd.reinstall")
            self.alerts.log(message, source="update", etype="action")
            self.flash(message, seconds=60)

    def _update_view(self):
        offer = getattr(self, "update_offer", None)
        if not offer:
            return None
        return {"lines": tui_update.panel_lines(offer, self.t), "busy": self.update_busy}

    def _handle_update_key(self, key: str) -> None:
        """Keys while the offer is on screen: a = update, o = skip this version, Esc = later."""
        if getattr(self, "update_busy", False):
            return
        if key == "a":
            self.update_busy = True

            def worker():
                try:
                    result = tui_update.apply()
                except Exception as exc:
                    result = {"ok": False, "err": str(exc)}
                self._update_results.put(("apply", result))

            self._update_thread = threading.Thread(target=worker, name="update-apply", daemon=True)
            self._update_thread.start()
        elif key == "o":
            tui_update.skip(self.update_offer["sha"])
            self.update_offer = None
            self.flash(self.t("upd.skipped"))
        elif key == ESC:
            self.update_offer = None

    def _disk_view(self):
        """What the disk space screen draws; None while it is closed."""
        disk = getattr(self, "disk", None)
        return disk.view() if disk is not None and disk.is_open else None

    def _settings_view(self):
        """What the settings screen draws; None while it is closed."""
        settings = getattr(self, "settings", None)
        return settings.view() if settings is not None and settings.is_open else None

    def _drivers_state(self):
        """Inventory only while the "d" view is open (None = loading)."""
        if getattr(self, "detail_view", None) != "drivers" or not hasattr(self, "drivers"):
            return None
        return self._safe("drivers", self.drivers.get, None)

    def snapshot_json(self, state: dict | None = None) -> str:
        """Serializable snapshot for --json / --json-stream (Electron backend)."""
        state = state or self.sample()
        payload = {k: v for k, v in state.items()
                   if k not in ("series", "events", "detail_view", "detail_page", "drivers", "help_visible",
                                "events_visible", "events_filter", "message", "theme", "update_view", "disk_view", "panels_hidden",
                                "os", "long_history")}
        payload["series"] = {name: serie.values() for name, serie in self.series.items()}
        payload["events"] = [list(e) for e in self.alerts.events]
        payload["version"] = __import__("rog_monitor").__version__
        payload["ts"] = round(time.time(), 3)   # F2-08: hora de la muestra (exportes/latencia)
        # Envelope schema (integer, distinct from the app `version`). Bump ONLY on
        # breaking changes: a key removed/renamed or a unit changed. Adding keys
        # is not breaking. When bumping, update tests/test_contract.py (REQUIRED)
        # and desktop/test/contract.test.js, and re-record tests/fixtures/.
        payload["schema"] = 1
        return json.dumps(payload)

    def handle_key(self, key: str, state: dict) -> bool:
        """Returns False to quit."""
        t = self.t
        if key.startswith(MOUSE):
            return self.handle_mouse(key, state)
        if key == "q":
            return False
        if getattr(self, "update_offer", None):
            self._handle_update_key(key)
            return True
        settings = getattr(self, "settings", None)
        if settings is not None and settings.is_open:
            self._settings_effect(settings.handle(key, state), state)
            return True
        disk = getattr(self, "disk", None)
        if disk is not None and disk.is_open:
            disk.handle(key)
            return True
        procview = getattr(self, "procview", None)
        if procview is not None and procview.is_open:
            procview.handle(key)
            return True
        if key == "o" and procview is not None:
            procview.open()
            self.help_visible = self.events_visible = False
            self.detail_view = None
            return True
        if key == "w" and disk is not None:
            disk.open()
            self.help_visible = self.events_visible = False
            self.detail_view = None
            return True
        if key == "c" and settings is not None:
            settings.open(state, lang=self.t.lang, interval=self.interval)
            self.help_visible = self.events_visible = False
            self.detail_view = None
            return True
        if key == " " and (getattr(self, "detail_view", None) or self.help_visible or self.events_visible):
            key = ESC  # Space leaves a detail screen too (Esc, right click and its own key also do)
        if key == ESC:  # Esc cierra ayuda/eventos (no hace nada si no hay overlay)
            self.help_visible = self.events_visible = False
            self.detail_view = None
        elif key in ("[", "]"):
            self.detail_page = max(0, getattr(self, "detail_page", 0) + (1 if key == "]" else -1))
        elif key in ("i", "u", "s", "d"):
            self.detail_page = 0
            target = {"i": "cpu", "u": "gpu", "s": "provenance", "d": "drivers"}[key]
            self.detail_view = None if getattr(self, "detail_view", None) == target else target
            self.help_visible = self.events_visible = False
        elif key == "l":  # persistent history: summary of the last 24 h
            self.detail_page = 0
            self.detail_view = None if getattr(self, "detail_view", None) == "history" else "history"
            self.help_visible = self.events_visible = False
            if self.detail_view == "history":
                state["long_history"] = self.long_history(force=True)
        elif key == "h":
            self.detail_view = None
            self.help_visible = not self.help_visible
            self.events_visible = False
        elif key == "v":
            self.detail_view = None
            self.events_visible = not self.events_visible
            self.help_visible = False
        elif key == "f":  # filtro de severidad: todos -> warn+ -> crit
            self.events_filter = EVENT_FILTERS[(EVENT_FILTERS.index(self.events_filter) + 1)
                                               % len(EVENT_FILTERS)]
        elif key == "t":
            self.theme = THEME_CYCLE[(THEME_CYCLE.index(self.theme) + 1) % len(THEME_CYCLE)] \
                if self.theme in THEME_CYCLE else THEME_CYCLE[0]
            self.config.data["theme"] = self.theme
            self.config.save()
        elif key in ("p", "g") and _os_name() != "linux":
            self.flash(t("unsupported_os"))  # profiles and GPU mode are Linux-only
        elif key == "p":
            self._request_profile_cycle(state)
        elif key == "g":
            self._request_gpu_toggle(state)
        elif key == "e":
            path = actions.export_history(self.series, self.alerts.events)
            self.flash(t("exported", path=path))
        return True

    def _settings_effect(self, effect, state: dict) -> None:
        """Carries out what the settings screen asked for (tui_settings.SettingsMode)."""
        if not effect or effect[0] == "close":
            return
        t = self.t
        if effect[0] == "config" and effect[1].startswith("ui.panel."):
            _, key, value = effect
            panel = key.rsplit(".", 1)[1]
            hidden = set(getattr(self, "panels_hidden", set()))
            (hidden.add if value == "off" else hidden.discard)(panel)
            self.panels_hidden = hidden
            state["panels_hidden"] = sorted(hidden)
            self.config.data["tui_panels_hidden"] = sorted(hidden)
            item = tui_settings.Item(key, "ui", "", value)
            self.flash(t("set.applied", what=t("set.panel_" + panel), value=tui_settings.show_value(item, value, t))
                       if self.config.save() else t("set.config_failed"))
            return
        if effect[0] == "config":
            _, key, value = effect
            name = {"ui.theme": "theme", "ui.lang": "lang", "ui.interval": "interval"}[key]
            self.config.data[name] = value
            if key == "ui.theme":
                self.theme = value
            elif key == "ui.lang":
                self.t = t = Translator(value)
                if hasattr(self.alerts, "t"):
                    self.alerts.t = t
            else:
                self.interval = float(value)
            label = t({"ui.theme": "set.theme", "ui.lang": "set.lang",
                       "ui.interval": "set.interval"}[key])
            item = tui_settings.Item(key, "ui", "", value)
            self.flash(t("set.applied", what=label, value=tui_settings.show_value(item, value, t))
                       if self.config.save() else t("set.config_failed"))
            return
        if effect[0] == "plan":
            plan = effect[1]
            if self._settings_thread and self._settings_thread.is_alive():
                self.flash(t("set.busy"))
                return

            def worker():
                self._settings_results.put((plan, tui_settings.run_plan(plan)))

            self._settings_thread = threading.Thread(target=worker, daemon=True)
            self._settings_thread.start()
            self.flash(t("set.busy"))

    def _drain_settings_results(self) -> None:
        t = self.t
        results = getattr(self, "_settings_results", None)
        while results is not None:
            try:
                plan, result = results.get_nowait()
            except queue.Empty:
                return
            what = t(plan["label"], **plan["label_args"]) if plan["label_args"] else t(plan["label"])
            item = tui_settings.Item(plan["key"], "", plan["label"], plan["value"])
            value = tui_settings.show_value(item, plan["value"], t)
            if result["ok"]:
                message = t("set.applied", what=what, value=value)
                self.alerts.log(message, source="settings", etype="action")
            elif result["written"]:
                message = t("set.saved_not_applied", what=what, err=result["err"][:60])
            else:
                message = t("set.failed", what=what, err=result["err"][:60])
            self.flash(message)
            self.settings.finished()
            if plan["key"] == "gpu.mode":
                self.gpu.invalidate()

    def _request_gpu_toggle(self, state: dict) -> None:
        """Mode changes can block for a long time inside supergfxd; run them
        in a worker thread so the UI keeps refreshing."""
        if self._gpu_thread and self._gpu_thread.is_alive():
            self.flash(self.t("gpu_mode_busy"))
            return
        gpu = state["gpu"]
        target, cancelling = actions.gpu_toggle_target(gpu.get("mode"), gpu.get("pending"))

        def worker():
            ok, err = actions.set_gpu_mode(target)
            self._gpu_results.put((ok, target, cancelling, err))

        self._gpu_thread = threading.Thread(target=worker, daemon=True)
        self._gpu_thread.start()
        self.flash(self.t("gpu_mode_sent", m=target))

    def _request_profile_cycle(self, state: dict) -> None:
        """busctl can take up to its timeout with a busy power-profiles-daemon: the change
        runs in a thread and the TUI keeps refreshing (the screen used to freeze)."""
        if self._profile_thread and self._profile_thread.is_alive():
            return
        current = state.get("ppd_profile")
        target = actions.next_profile(current)

        def worker():
            ok, done = actions.cycle_profile(current)
            self._profile_results.put((ok, done))

        self._profile_thread = threading.Thread(target=worker, daemon=True)
        self._profile_thread.start()
        self.flash(self.t("profile_sending", p=target))

    def _drain_profile_results(self) -> None:
        t = self.t
        while True:
            try:
                ok, target = self._profile_results.get_nowait()
            except queue.Empty:
                return
            if ok:
                self.alerts.log(t("profile_set", p=target), source="power", etype="action")
                self.flash(t("profile_set", p=target))
            else:
                self.flash(t("profile_err", p=target))

    def _drain_gpu_results(self) -> None:
        t = self.t
        while True:
            try:
                ok, target, cancelling, err = self._gpu_results.get_nowait()
            except queue.Empty:
                return
            if ok:
                message = t("gpu_mode_cancel", m=target) if cancelling \
                    else t("gpu_mode_set", m=target)
                self.alerts.log(message, source="gpu", etype="action")
            else:
                message = t("gpu_mode_err", e=(err or "?")[:60])
            self.flash(message)
            self.gpu.invalidate()

    def run_once(self) -> None:
        console = Console()
        # prime delta-based readers (process CPU%, RAPL watts)
        self.procs.read()
        self.rapl.read_watts()
        time.sleep(0.5)
        console.print(ui.build(self.sample(), self.t, console.width))

    def run_json(self, stream: bool, schema: int = 1, summary: bool = False) -> None:
        from uuid import uuid4
        from .telemetry_protocol import TelemetryEncoder

        encoder = TelemetryEncoder(uuid4().hex) if schema == 2 else None
        def encode(line):
            return json.dumps(encoder.encode(json.loads(line)), separators=(',', ':'), allow_nan=False) if encoder else line

        if not stream:
            self.procs.read()
            self.rapl.read_watts()
            time.sleep(0.5)
            if summary:
                # --json-summary: small summary for widgets (packaging/plasma).
                from .widget_summary import summarize
                print(json.dumps(summarize(json.loads(self.snapshot_json())), allow_nan=False))
                return
            print(encode(self.snapshot_json()))
            return
        # Cebar lectores por delta (CPU% de procesos, vatios RAPL) como en el
        # camino no-stream, para que la primera línea no salga vacía.
        self.procs.read()
        self.rapl.read_watts()
        time.sleep(0.5)
        next_tick = time.monotonic()
        self._start_history()
        self._start_last_shutdown()
        try:
            while True:
                try:
                    line = encode(self.snapshot_json())
                except BrokenPipeError:
                    raise  # el lector de la tubería se fue: terminar limpio, no reintentar
                except Exception:
                    # Un fallo puntual no debe matar al productor NDJSON: se
                    # registra y se sigue (con sleep, sin bucle caliente).
                    self._log_error()
                else:
                    print(line, flush=True)
                next_tick = _next_deadline(next_tick, self.interval, time.monotonic())
                # Clamped to one interval: (t + interval) - t can round a hair above
                # interval when the clock reads the same twice (coarse on Windows).
                time.sleep(min(self.interval, max(0.0, next_tick - time.monotonic())))
        except (KeyboardInterrupt, BrokenPipeError):
            pass
        finally:
            self._stop_history()
            self._stop_last_shutdown()

    def run(self) -> None:
        console = Console()
        self._start_history()
        self._start_update_check()
        restore_title = name_terminal(console)
        try:
            self._run_tui(console)
        finally:
            restore_title()
            disk = getattr(self, "disk", None)
            if disk is not None:
                disk.shutdown()  # a scan in progress stops with the TUI
            self._stop_history()

    def _run_tui(self, console) -> None:
        state = self._tui_sample()

        # Manejador de SIGWINCH: sólo activa la bandera (reentrancy-safe).
        # El bucle principal detecta _resized y re-renderiza con el ancho nuevo.
        def _on_resize(signum, frame):
            self._resized = True

        if hasattr(signal, "SIGWINCH"):
            signal.signal(signal.SIGWINCH, _on_resize)

        # SIGTERM/SIGHUP salen como Ctrl-C: la excepción atraviesa el `with`
        # y restaura pantalla alternativa y termios.
        def _on_term(signum, frame):
            raise KeyboardInterrupt

        for name in ("SIGTERM", "SIGHUP"):
            if hasattr(signal, name):
                signal.signal(getattr(signal, name), _on_term)

        try:
            mouse = not os.environ.get("ROG_MONITOR_NO_MOUSE")
            with KeyReader(mouse=mouse) as keyboard, Live(
                ui.build(state, self.t, console.width, console.height),
                console=console,
                screen=True,
                auto_refresh=False,
            ) as live:
                running = True
                deadline = time.monotonic()
                # Without SIGWINCH (Windows) a resize is detected by polling
                poll_size = not hasattr(signal, "SIGWINCH")
                last_size = (console.width, console.height)
                while running:
                    deadline = _next_deadline(deadline, self.interval, time.monotonic())
                    while running and time.monotonic() < deadline:
                        if poll_size and (console.width, console.height) != last_size:
                            last_size = (console.width, console.height)
                            self._resized = True
                        # Responder a resize antes de esperar la próxima tecla
                        if self._resized:
                            self._resized = False
                            try:
                                live.update(
                                    ui.build(state, self.t, console.width, console.height),
                                    refresh=True,
                                )
                            except Exception:
                                self._log_error()
                        key = keyboard.get(timeout=0.1)
                        settings_open = (self._settings_view() is not None
                                         or self._disk_view() is not None
                                         or getattr(self, "update_offer", None) is not None)
                        settings_open = settings_open or getattr(getattr(self, "procview", None), "is_open", False)
                        if key is None or (key not in BOUND_KEYS and key != ESC
                                           and not key.startswith(MOUSE) and not settings_open):
                            continue  # tecla sin acción: no tocar nada
                        try:
                            running = self.handle_key(key, state)
                            if not running:
                                break
                            # Sin sample(): sólo se refresca lo que cambió la tecla.
                            # Muestrear aquí avanzaba las gráficas y rompía los deltas.
                            state.update(theme=self.theme,
                                         detail_view=self.detail_view,
                                         drivers=self._drivers_state(),
                                         detail_page=self.detail_page,
                                         help_visible=self.help_visible,
                                         events_visible=self.events_visible,
                                         events_filter=self.events_filter,
                                         message=self.message,
                                         settings_view=self._settings_view(),
                                         disk_view=self._disk_view(),
                                         panels_hidden=sorted(getattr(self, "panels_hidden", ())),
                                         update_view=self._update_view())
                            state["procs_view"] = self._procs_view(state)
                            live.update(ui.build(state, self.t, console.width, console.height),
                                        refresh=True)
                        except Exception:
                            self._log_error()
                    if not running:
                        break
                    if self._resized:
                        self._resized = False
                    try:
                        state = self._tui_sample()
                        live.update(ui.build(state, self.t, console.width, console.height), refresh=True)
                    except Exception:
                        self._log_error()
            # El bloque `with` ya salió: pantalla alternativa restaurada,
            # modos de ratón desactivados, termios restaurado.
            # Ahora es seguro escribir al terminal normal.
            self.fans.persist_max()
            if sys.stdout.isatty():
                sys.stdout.write("\x1b[?25h")  # asegurar cursor visible
                sys.stdout.flush()
            print(self.t("exiting"))
        except KeyboardInterrupt:
            # Ctrl-C: salida limpia igual que 'q'
            self.fans.persist_max()
            if sys.stdout.isatty():
                sys.stdout.write("\x1b[?25h")
                sys.stdout.flush()
            print(self.t("exiting"))
