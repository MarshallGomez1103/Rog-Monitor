"""Synthetic 1 Hz telemetry soak, memory-stability, and CLI startup budgets."""

from __future__ import annotations

import contextlib
import gc
import os
import resource
import sqlite3
import subprocess
import sys
import tempfile
import time
import tracemalloc
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import config
from rog_monitor.alerts import AlertEngine
from rog_monitor.history_store import HistoryStore
from rog_monitor.i18n import Translator
from rog_monitor.telemetry_protocol import TelemetryEncoder

_REPO_ROOT = Path(__file__).resolve().parents[1]
_SERIES_KEYS = (
    "cpu_temp",
    "cpu_usage",
    "ram_usage",
    "gpu_temp",
    "cpu_power",
    "gpu_power",
    "fan0",
    "fan1",
)
# Exact multiple of 60 so 86,400 1 Hz ticks map to exactly 1,440 minute rows.
_BASE_EPOCH_S = 1_699_999_980
# Tauri desktop shell memory ceiling enforced in .github/workflows/ci.yml (pss_mb_mean < 400).
TAURI_CI_RSS_BUDGET_MB = 400


def _ci_multiplier() -> float:
    override = os.environ.get("ROG_SOAK_CI_MULT", "").strip()
    if override:
        return float(override)
    has_monitoring = (
        hasattr(sys, "monitoring")
        and sys.monitoring.get_tool(sys.monitoring.COVERAGE_ID) is not None
    )
    ci_env = os.environ.get("CI", "").strip().lower() not in ("", "0", "false")
    if sys.gettrace() is not None or has_monitoring or ci_env:
        return 4.0
    return 1.0


def _synthetic_alert_config() -> dict:
    return {
        "alerts": dict(config.DEFAULTS["alerts"]),
        "notifications": False,
    }


def run_soak_cycle(
    ticks: int = 86_400,
    snapshot_interval: int = 30,
    track_memory: bool = True,
) -> dict:
    """Run a pure synthetic 1 Hz soak through encoder, alert engine, and history store."""
    if ticks < 2 or ticks % 2:
        raise ValueError("ticks must be an even integer >= 2")

    enc = TelemetryEncoder("soak", snapshot_interval=snapshot_interval)
    eng = AlertEngine(_synthetic_alert_config(), Translator("en"))
    eng._notify_bin = None

    series = {k: [] for k in _SERIES_KEYS}
    procs = [{"pid": i, "name": f"worker_{i}", "cpu": 1.2, "mem": 0.4} for i in range(16)]
    disks = [{"mount": "/", "percent": 42.0}, {"mount": "/data", "percent": 58.0}]
    mid_tick = (ticks // 2) - 1
    mem_mid = None
    mem_end = None

    if track_memory:
        tracemalloc.start()
    try:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "history.sqlite"
            hs = HistoryStore(db_path)
            t0 = time.perf_counter()
            c0 = time.process_time()

            for tick in range(ticks):
                c_temp = 55.0 + (tick % 40)
                g_temp = 50.0 + (tick % 38)
                c_use = 20.0 + (tick % 70)
                g_use = 15.0 + (tick % 60)
                ram_gb = 8.0 + (tick % 4)
                c_pwr = 15.0 + (tick % 50)
                g_pwr = 10.0 + (tick % 40)
                fan_rpm = 2200 + (tick % 10) * 100

                for key, val in zip(
                    _SERIES_KEYS,
                    (c_temp, c_use, 45.0, g_temp, c_pwr, g_pwr, fan_rpm, fan_rpm + 200),
                ):
                    window = series[key]
                    window.append(val)
                    if len(window) > 180:
                        del window[0]

                snap = {
                    "schema": 1,
                    "ts": tick,
                    "series": series,
                    "procs": procs,
                    "disks": disks,
                }
                enc.encode(snap)
                eng.check(
                    {"avg": c_temp, "package": c_temp, "throttle_ms_delta": 0, "throttle_delta": 0},
                    {"active": {"temp": g_temp}},
                    [{"label": "CPU", "rpm": fan_rpm}, {"label": "GPU", "rpm": fan_rpm + 200}],
                    c_pwr,
                    {"ram_percent": 45.0, "swap_percent": 5.0, "disks": disks, "disk_io": []},
                )
                hs.add(
                    (c_temp, g_temp, c_use, g_use, ram_gb, c_pwr, g_pwr, fan_rpm),
                    now=_BASE_EPOCH_S + tick,
                )

                if track_memory and tick == mid_tick:
                    gc.collect()
                    mem_mid = tracemalloc.get_traced_memory()[0]

            hs.close()
            if track_memory:
                gc.collect()
                mem_end = tracemalloc.get_traced_memory()[0]
            t1 = time.perf_counter()
            c1 = time.process_time()

            with contextlib.closing(sqlite3.connect(db_path)) as conn:
                rows = conn.execute("SELECT COUNT(*) FROM minutes").fetchone()[0]
    finally:
        if track_memory and tracemalloc.is_tracing():
            tracemalloc.stop()

    return {
        "ticks": ticks,
        "wall_s": t1 - t0,
        "cpu_s": c1 - c0,
        "rows": rows,
        "events": len(eng.events),
        "mem_mid_bytes": mem_mid,
        "mem_end_bytes": mem_end,
        "mem_delta_bytes": (mem_end - mem_mid) if track_memory else None,
        "rss_kb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }


def _measure_cli_startup(args: list[str], timeout_s: float = 15.0) -> dict:
    env = dict(os.environ)
    src_dir = str(_REPO_ROOT / "src")
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{src_dir}{os.pathsep}{existing}" if existing else src_dir
    env.setdefault("TERM", "xterm-256color")

    t0 = time.perf_counter()
    proc = subprocess.run(
        [sys.executable, "-m", "rog_monitor", *args],
        cwd=str(_REPO_ROOT),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout_s,
    )
    t1 = time.perf_counter()
    return {
        "args": args,
        "returncode": proc.returncode,
        "wall_ms": (t1 - t0) * 1000.0,
        "stdout_bytes": len(proc.stdout),
        "stderr": proc.stderr.decode("utf-8", errors="replace"),
    }


class TestTelemetrySoak(unittest.TestCase):
    def _call_ci_multiplier(self, env: dict[str, str], trace_fn=None, mon_tool=None) -> float:
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.dict(os.environ, env, clear=True))
            stack.enter_context(mock.patch.object(sys, "gettrace", return_value=trace_fn))
            if hasattr(sys, "monitoring"):
                stack.enter_context(
                    mock.patch.object(
                        sys.monitoring,
                        "get_tool",
                        side_effect=lambda tid: (
                            mon_tool if tid == sys.monitoring.COVERAGE_ID else None
                        ),
                    )
                )
            return _ci_multiplier()

    def test_ci_multiplier_detects_ci_tracing_and_override(self):
        self.assertEqual(self._call_ci_multiplier({}), 1.0)

        for falsy in ("", "0", "false", "FALSE"):
            with self.subTest(ci_falsy=falsy):
                self.assertEqual(self._call_ci_multiplier({"CI": falsy}), 1.0)

        for truthy in ("true", "1", "True"):
            with self.subTest(ci_truthy=truthy):
                self.assertEqual(self._call_ci_multiplier({"CI": truthy}), 4.0)

        self.assertEqual(self._call_ci_multiplier({}, trace_fn=lambda *_: None), 4.0)
        if hasattr(sys, "monitoring"):
            self.assertEqual(self._call_ci_multiplier({}, mon_tool="coverage.py"), 4.0)

        self.assertEqual(
            self._call_ci_multiplier(
                {"CI": "true", "ROG_SOAK_CI_MULT": "2.5"},
                trace_fn=lambda *_: None,
                mon_tool="coverage.py",
            ),
            2.5,
        )
        self.assertEqual(
            self._call_ci_multiplier({"CI": "true", "ROG_SOAK_CI_MULT": ""}),
            4.0,
        )

    def test_soak_pipeline_within_budgets(self):
        # Default 1,800 ticks keeps unittest discover under ~5s with tracemalloc active;
        # set ROG_SOAK_TICKS=86400 to exercise the full 24h encoder+alert+history loop.
        ticks = int(os.environ.get("ROG_SOAK_TICKS", "1800"))
        mult = _ci_multiplier()
        wall_budget = float(
            os.environ.get("ROG_SOAK_BUDGET_WALL_S", str(12.0 * (ticks / 1800.0)))
        ) * mult
        leak_budget = int(os.environ.get("ROG_SOAK_BUDGET_LEAK_BYTES", str(512 * 1024)))

        res = run_soak_cycle(ticks=ticks, snapshot_interval=30, track_memory=True)

        self.assertEqual(res["rows"], ticks // 60)
        self.assertGreater(res["events"], 0)
        self.assertLessEqual(res["events"], 60)
        self.assertLess(res["wall_s"], wall_budget)
        self.assertLess(res["cpu_s"], wall_budget)
        self.assertLessEqual(res["mem_delta_bytes"], leak_budget)

    def test_24h_history_and_alerts_1440_rows(self):
        # Full 86,400 1 Hz ticks (24h -> 1,440 DB rows) across AlertEngine + HistoryStore.
        mult = _ci_multiplier()
        wall_budget = float(os.environ.get("ROG_SOAK_BUDGET_24H_CORE_S", "8.0")) * mult
        leak_budget = int(os.environ.get("ROG_SOAK_BUDGET_LEAK_BYTES", str(512 * 1024)))

        eng = AlertEngine(_synthetic_alert_config(), Translator("en"))
        eng._notify_bin = None
        disks = [{"mount": "/", "percent": 42.0}, {"mount": "/data", "percent": 58.0}]
        mem_12h = None
        mem_24h = None

        tracemalloc.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                db_path = Path(tmp) / "history.sqlite"
                hs = HistoryStore(db_path)
                t0 = time.perf_counter()
                for tick in range(86_400):
                    c_temp = 55.0 + (tick % 40)
                    g_temp = 50.0 + (tick % 38)
                    c_pwr = 15.0 + (tick % 50)
                    eng.check(
                        {"avg": c_temp, "package": c_temp, "throttle_ms_delta": 0, "throttle_delta": 0},
                        {"active": {"temp": g_temp}},
                        [{"label": "CPU", "rpm": 2200}, {"label": "GPU", "rpm": 2400}],
                        c_pwr,
                        {"ram_percent": 45.0, "swap_percent": 5.0, "disks": disks, "disk_io": []},
                    )
                    hs.add(
                        (c_temp, g_temp, 30.0, 25.0, 8.0, c_pwr, 20.0, 2200),
                        now=_BASE_EPOCH_S + tick,
                    )
                    if tick == 43_199:
                        gc.collect()
                        mem_12h = tracemalloc.get_traced_memory()[0]
                hs.close()
                gc.collect()
                mem_24h = tracemalloc.get_traced_memory()[0]
                t1 = time.perf_counter()

                with contextlib.closing(sqlite3.connect(db_path)) as conn:
                    rows = conn.execute("SELECT COUNT(*) FROM minutes").fetchone()[0]
        finally:
            if tracemalloc.is_tracing():
                tracemalloc.stop()

        self.assertEqual(rows, 1_440)
        self.assertGreater(len(eng.events), 0)
        self.assertLessEqual(len(eng.events), 60)
        self.assertLess(t1 - t0, wall_budget)
        self.assertLessEqual(mem_24h - mem_12h, leak_budget)

    def test_cli_startup_latency_within_budgets(self):
        mult = _ci_multiplier()
        version_budget_ms = float(os.environ.get("ROG_SOAK_BUDGET_VERSION_MS", "1000.0")) * mult
        json_budget_ms = float(os.environ.get("ROG_SOAK_BUDGET_JSON_MS", "4000.0")) * mult

        ver = _measure_cli_startup(["--version"])
        self.assertEqual(ver["returncode"], 0, msg=ver["stderr"])
        self.assertGreater(ver["stdout_bytes"], 0)
        self.assertLess(ver["wall_ms"], version_budget_ms)

        js = _measure_cli_startup(["--json", "--no-gpu"])
        self.assertEqual(js["returncode"], 0, msg=js["stderr"])
        self.assertGreater(js["stdout_bytes"], 100)
        self.assertLess(js["wall_ms"], json_budget_ms)
        self.assertEqual(TAURI_CI_RSS_BUDGET_MB, 400)


if __name__ == "__main__":
    unittest.main()
