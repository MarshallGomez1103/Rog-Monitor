"""Veredicto por run (STABLE / THROTTLING / HEADROOM), table-driven, sin hardware.

Las series se construyen para que las magnitudes salgan exactas: tasa A en la
primera mitad y B en la segunda (con 12 muestras, tercio inicial = A y final = B),
temperatura constante (p95 = temp) y contador de throttling lineal.
"""

import json
import unittest
from unittest import mock

from rog_monitor import benchmarks as bm


def mk(kind="cpu", n=12, a=1000.0, b=None, temp=70.0, limit=100.0, throttle_ms=None,
       freq=None, max_ghz=None, cap=None, reps=1, warm=0, gpu_clock=(1800.0, None), no_temp=False):
    b = a if b is None else b
    samples = []
    for rep in range(1, reps + 1):
        work = 0.0
        for i in range(-warm, n):
            s = {"t": float(i + 100 * rep), "rep": rep, "warmup": i < 0}
            if kind == "cpu":
                s["work"] = work
                work += a if i < n // 2 else b
                if not no_temp:
                    s["cpu_package"] = temp
                    s["cpu_temp"] = temp - 5
                if throttle_ms is not None:
                    s["cpu_throttle_ms"] = throttle_ms * max(i, 0) / (n - 1)
                if freq is not None:
                    s["cpu_freq_ghz"] = freq
            else:
                ga, gb = gpu_clock
                s["gpu_clock_mhz"] = ga if (gb is None or i < n // 2) else gb
                if not no_temp:
                    s["gpu_temp"] = temp
            samples.append(s)
    measured = [[s for s in samples if s["rep"] == r and not s["warmup"]] for r in range(1, reps + 1)]
    cond = {"cpu_max_ghz": max_ghz}
    cond["gpu_temp_limit_c" if kind == "gpu" else "cpu_temp_limit_c"] = limit
    summary = {}
    if cap is not None:
        summary = {"fan_cap": cap, "cap_respected": all(c["ok"] for c in cap.values())}
    return {"kind": kind, "samples": samples, "conditions": cond, "summary": summary,
            "stats": {"aggregate": bm.build_stats(measured)["aggregate"]}}


CAP_OVER = {"cpu_fan": {"cap": 4000, "max": 4600, "ok": False}, "gpu_fan": {"cap": 4000, "max": 4100, "ok": False}}
CAP_OK = {"cpu_fan": {"cap": 4000, "max": 3900, "ok": True}}

# (nombre, kwargs de mk, veredicto, severidad, códigos de razón en orden)
CASES = [
    ("headroom", {}, "headroom", None, ["temp_margin", "throughput_steady"]),
    ("headroom_fan_cap_ok", {"cap": CAP_OK}, "headroom", None, ["temp_margin", "throughput_steady"]),
    ("drop_warn", {"b": 900.0}, "throttling", "warn", ["throughput_drop"]),
    ("drop_crit", {"b": 800.0}, "throttling", "crit", ["throughput_drop"]),
    ("drop_boundary_is_throttling", {"b": 920.0}, "throttling", "warn", ["throughput_drop"]),
    ("temp_at_limit", {"temp": 98.0}, "throttling", "crit", ["temp_at_limit"]),
    ("temp_at_limit_boundary", {"temp": 97.0}, "throttling", "crit", ["temp_at_limit"]),
    ("crit_first_then_warn", {"temp": 99.0, "b": 900.0}, "throttling", "crit",
     ["temp_at_limit", "throughput_drop"]),
    ("max_two_reasons", {"temp": 99.0, "b": 900.0, "throttle_ms": 1000.0, "freq": 1.0, "max_ghz": 4.0},
     "throttling", "crit", ["temp_at_limit", "throughput_drop"]),
    ("throttle_time", {"throttle_ms": 500.0}, "throttling", "warn", ["throttle_time"]),
    ("clock_low", {"freq": 2.0, "max_ghz": 4.0}, "throttling", "warn", ["clock_low"]),
    ("clock_ok", {"freq": 3.2, "max_ghz": 4.0}, "headroom", None, ["temp_margin", "throughput_steady"]),
    ("stable_small_margin", {"temp": 90.0}, "stable", None, ["temp_margin", "throughput_steady"]),
    ("headroom_margin_boundary", {"temp": 85.0}, "headroom", None, ["temp_margin", "throughput_steady"]),
    ("steady_boundary", {"b": 970.0}, "headroom", None, ["temp_margin", "throughput_steady"]),
    ("stable_drift", {"b": 950.0}, "stable", None, ["throughput_drift", "temp_margin"]),
    ("stable_fan_cap", {"cap": CAP_OVER}, "stable", None, ["fan_cap_exceeded", "throughput_steady"]),
    ("stable_no_temp", {"no_temp": True}, "stable", None, ["temp_unknown", "throughput_steady"]),
    ("stable_throttle_known_zero", {"no_temp": True, "n": 4, "throttle_ms": 0.0}, "stable", None,
     ["temp_unknown", "sustain_unknown"]),
    ("too_few_samples_no_drop", {"n": 5, "b": 500.0}, "stable", None, ["sustain_unknown", "temp_margin"]),
    ("insufficient", {"no_temp": True, "n": 3}, None, None, ["insufficient_data"]),
    ("gpu_headroom", {"kind": "gpu", "temp": 60.0, "limit": 85.0}, "headroom", None,
     ["temp_margin", "gpu_clock_steady"]),
    ("gpu_clock_drop", {"kind": "gpu", "temp": 60.0, "limit": 85.0, "gpu_clock": (1800.0, 1500.0)},
     "throttling", "crit", ["gpu_clock_drop"]),
    ("gpu_at_limit", {"kind": "gpu", "temp": 84.0, "limit": 85.0}, "throttling", "crit", ["temp_at_limit"]),
    ("warmup_ignored", {"warm": 5}, "headroom", None, ["temp_margin", "throughput_steady"]),
]


class VerdictTable(unittest.TestCase):
    def test_cases(self):
        for name, kw, verdict, severity, codes in CASES:
            with self.subTest(name):
                out = bm.compute_verdict(mk(**kw))
                self.assertEqual(out["verdict"], verdict)
                self.assertEqual(out["severity"], severity)
                self.assertEqual([r["code"] for r in out["reasons"]], codes)
                self.assertLessEqual(len(out["reasons"]), bm.VERDICT_REASONS_MAX)
                json.dumps(out, allow_nan=False)

    def test_reasons_carry_the_numbers(self):
        r = bm.compute_verdict(mk(b=900.0))["reasons"][0]
        self.assertEqual(r, {"code": "throughput_drop", "value": 10.0, "limit": bm.VERDICT_DROP_THROTTLE_PCT})
        r = bm.compute_verdict(mk(temp=98.0))["reasons"][0]
        self.assertEqual(r, {"code": "temp_at_limit", "sensor": "cpu", "value": 98.0, "limit": 100.0, "margin": 2.0})
        r = bm.compute_verdict(mk(throttle_ms=550.0))["reasons"][0]
        self.assertEqual(r, {"code": "throttle_time", "value": 550.0, "share": 5.0,
                             "limit": bm.VERDICT_THROTTLE_TIME_PCT})
        r = bm.compute_verdict(mk(freq=2.0, max_ghz=4.0))["reasons"][0]
        self.assertEqual(r, {"code": "clock_low", "value": 2.0, "max": 4.0, "ratio": 50.0, "limit": 55.0})
        r = bm.compute_verdict(mk(cap=CAP_OVER))["reasons"][0]
        self.assertEqual(r, {"code": "fan_cap_exceeded", "fan": "cpu_fan", "value": 4600, "limit": 4000})
        r = bm.compute_verdict(mk())["reasons"][0]
        self.assertEqual(r["need"], bm.VERDICT_HEADROOM_MARGIN_C)

    def test_thresholds_are_recorded_with_the_verdict(self):
        out = bm.compute_verdict(mk())
        self.assertEqual(out["thresholds"]["drop_throttle_pct"], bm.VERDICT_DROP_THROTTLE_PCT)
        self.assertEqual(out["thresholds"]["headroom_margin_c"], bm.VERDICT_HEADROOM_MARGIN_C)
        self.assertEqual(out["signals"]["temp_key"], "cpu_package")

    def test_falls_back_to_core_average_without_package(self):
        res = mk()
        for s in res["samples"]:
            s.pop("cpu_package")
        res["stats"]["aggregate"].pop("cpu_package")
        sig = bm.compute_verdict(res)["signals"]
        self.assertEqual((sig["temp_key"], sig["temp_p95"]), ("cpu_temp", 65.0))

    def test_missing_limit_skips_the_temperature_signal(self):
        res = mk(temp=99.0)
        res["conditions"] = {}
        out = bm.compute_verdict(res)
        self.assertEqual(out["verdict"], "stable")
        self.assertEqual([r["code"] for r in out["reasons"]], ["temp_unknown", "throughput_steady"])

    def test_empty_result(self):
        out = bm.compute_verdict({})
        self.assertIsNone(out["verdict"])


class Thirds(unittest.TestCase):
    def test_rate_drop_mean_of_reps(self):
        res = mk(b=900.0, reps=2)
        self.assertEqual(bm.thirds_drop_pct(res["samples"]), 10.0)

    def test_level_mode_and_increase_is_negative(self):
        s = [{"t": float(i), "rep": 1, "v": 100.0 if i < 6 else 110.0} for i in range(12)]
        self.assertEqual(bm.thirds_drop_pct(s, "v", cumulative=False), -10.0)

    def test_none_cases(self):
        self.assertIsNone(bm.thirds_drop_pct([]))
        flat = [{"t": 1.0, "rep": 1, "work": float(i)} for i in range(8)]   # sin Δt
        self.assertIsNone(bm.thirds_drop_pct(flat))
        zero = [{"t": float(i), "rep": 1, "work": 0.0} for i in range(8)]  # tasa inicial 0
        self.assertIsNone(bm.thirds_drop_pct(zero))

    def test_throttle_share(self):
        self.assertEqual(bm.throttle_share(mk(throttle_ms=110.0)["samples"]), (110.0, 1.0))
        self.assertEqual(bm.throttle_share(mk()["samples"]), (None, None))
        one = [{"t": 0.0, "rep": 1, "cpu_throttle_ms": 5.0}, {"t": 0.0, "rep": 1, "cpu_throttle_ms": 9.0}]
        self.assertEqual(bm.throttle_share(one), (4.0, None))


class FinishAddsVerdict(unittest.TestCase):
    def test_finish_attaches_a_verdict(self):
        res = mk()
        run = {"samples": res["samples"], "measured": res["samples"], "measured_reps": [res["samples"]],
               "runs": [{"rep": 1, "score_ips": 1000.0}], "warnings": [],
               "conditions": {"cpu_temp_limit_c": 100.0, "threads": 2}, "started_at": "x", "profile": None}
        with mock.patch.object(bm, "load_caps", lambda profile=None: {}):
            out = bm._finish("cpu", "t", 12, 0, 1, run, {})
        self.assertEqual(out["verdict"]["verdict"], "headroom")
        json.dumps(out, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
