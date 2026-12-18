"""Tests for the cross-platform soak monitor (leak detection + live backend smoke)."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SOAK_SCRIPT = REPO_ROOT / "scripts" / "soak-monitor.py"

_SPEC = importlib.util.spec_from_file_location("soak_monitor", SOAK_SCRIPT)
assert _SPEC and _SPEC.loader
soak_monitor = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(soak_monitor)


def _series(rss_fn, pss_fn=None, fd_fn=None, thr_fn=None, count=40, step_s=180.0):
    out = []
    for i in range(count):
        t = i * step_s
        out.append(
            {
                "t": t,
                "rss_mb": rss_fn(i),
                "pss_mb": pss_fn(i) if pss_fn else None,
                "fds": fd_fn(i) if fd_fn else 12,
                "threads": thr_fn(i) if thr_fn else 4,
            }
        )
    return out


class AnalyzeSeriesTests(unittest.TestCase):
    def test_flat_noisy_and_gc_sawtooth_pass(self):
        flat = _series(
            rss_fn=lambda i: 120.0 + (i % 3) * 0.5,
            pss_fn=lambda i: 95.0 + (i % 4) * 0.4,
            fd_fn=lambda i: 20 + (i % 2),
            thr_fn=lambda i: 6 + (i % 2),
        )
        res = soak_monitor.analyze_series(flat, mode="tauri")
        self.assertTrue(res["passed"], res)

        sawtooth = _series(rss_fn=lambda i: 110.0 + (i % 6) * 2.5, pss_fn=lambda i: 80.0 + (i % 6) * 2.0)
        res_gc = soak_monitor.analyze_series(sawtooth, mode="tauri")
        self.assertTrue(res_gc["passed"], res_gc)

    def test_steady_rss_pss_fd_and_thread_growth_fail(self):
        rss_leak = _series(rss_fn=lambda i: 100.0 + i * 1.2)
        res_rss = soak_monitor.analyze_series(rss_leak, mode="backend")
        self.assertFalse(res_rss["passed"])
        self.assertTrue(res_rss["metrics"]["rss_mb"]["leaked"])

        pss_leak = _series(rss_fn=lambda _i: 150.0, pss_fn=lambda i: 90.0 + i * 1.0)
        res_pss = soak_monitor.analyze_series(pss_leak, mode="tauri")
        self.assertFalse(res_pss["passed"])
        self.assertTrue(res_pss["metrics"]["pss_mb"]["leaked"])

        fd_leak = _series(rss_fn=lambda _i: 50.0, fd_fn=lambda i: 10 + i * 2)
        res_fd = soak_monitor.analyze_series(fd_leak, mode="backend")
        self.assertFalse(res_fd["passed"])
        self.assertTrue(res_fd["metrics"]["fds"]["leaked"])

        thr_leak = _series(rss_fn=lambda _i: 50.0, thr_fn=lambda i: 4 + i)
        res_thr = soak_monitor.analyze_series(thr_leak, mode="backend")
        self.assertFalse(res_thr["passed"])
        self.assertTrue(res_thr["metrics"]["threads"]["leaked"])

    def test_insufficient_samples_fails(self):
        res = soak_monitor.analyze_series([{"t": 0, "rss_mb": 10.0, "fds": 5, "threads": 1}])
        self.assertFalse(res["passed"])

    def test_single_condition_spike_and_warmup_trim_pass(self):
        # Warm-up spike in first 10% followed by flat steady-state must pass
        warm_spike = _series(
            rss_fn=lambda i: 40.0 + i * 25.0 if i < 4 else 140.0 + (i % 2) * 0.2
        )
        res_warm = soak_monitor.analyze_series(warm_spike, mode="backend", warmup_fraction=0.1)
        self.assertTrue(res_warm["passed"], res_warm)

        # High slope but tiny delta (< 10 MB) must pass
        low_delta = _series(rss_fn=lambda i: 100.0 + i * 0.1, step_s=20.0)
        res_low_d = soak_monitor.analyze_series(low_delta, mode="backend")
        self.assertTrue(res_low_d["passed"], res_low_d)


class LiveSoakSmokeTests(unittest.TestCase):
    def test_self_process_sampling_and_backend_smoke(self):
        snap = soak_monitor.sample_process_tree(os.getpid())
        self.assertIsNotNone(snap)
        self.assertGreater(snap["rss_mb"], 0)
        self.assertGreaterEqual(snap["threads"], 1)

        with tempfile.TemporaryDirectory() as tmp:
            out_json = Path(tmp) / "soak.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SOAK_SCRIPT),
                    "--mode",
                    "backend",
                    "--duration",
                    "4",
                    "--sample-interval",
                    "0.8",
                    "--out",
                    str(out_json),
                ],
                cwd=str(REPO_ROOT),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=35,
            )
            self.assertEqual(
                proc.returncode,
                0,
                msg=f"soak smoke failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}",
            )
            data = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertTrue(data["passed"])
            self.assertGreaterEqual(len(data["samples"]), 4)
            self.assertGreaterEqual(data["stream_stats"]["frames"], 1)


if __name__ == "__main__":
    unittest.main()
