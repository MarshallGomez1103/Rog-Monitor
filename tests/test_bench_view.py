"""Benchmark terminal report (bench_view) and text parity with the app."""

import re
import unittest
from pathlib import Path

from rog_monitor import bench_view as bv
from rog_monitor import benchmarks as bm
from rog_monitor.i18n import STRINGS, Translator

from tests.test_bench_verdict import mk

ROOT = Path(__file__).resolve().parents[1]
LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")

SPLIT = {
    "kinds": ["int", "float", "bulk"], "seconds": 3, "warmup_seconds": 1, "topology": "hybrid",
    "affinity": True, "elapsed_s": 26.4, "avx": {"measured": False, "reason": "native_code_required"},
    "groups": [
        {"name": "P", "cpus": "0-11", "threads": 12, "pinned": True,
         "results": {"int": {"rate": 1.2e8, "per_thread": 1.0e7, "unit": "iter/s"},
                     "float": {"rate": 2.4e8, "per_thread": 2.0e7, "unit": "iter/s"},
                     "bulk": {"rate": 60000.0, "per_thread": 5000.0, "unit": "MiB/s"}}},
        {"name": "E", "cpus": "12-19", "threads": 8, "pinned": False,
         "results": {"int": {"rate": None, "per_thread": None, "unit": "iter/s"}}},
    ],
}


def full_result(**kw):
    res = mk(**kw)
    res.update(ok=True, seconds=12, repetitions=1, tool="CPU al 100% · 4 hilos en paralelo",
               throughput={"unit": "iter/s", "score_ips": 6.45e7})
    res["verdict"] = bm.compute_verdict(res)
    return res


class Labels(unittest.TestCase):
    def test_every_label_has_8_non_empty_languages_and_reaches_the_tui(self):
        for key, tr in bv.LABELS.items():
            self.assertEqual(tuple(tr), LANGS, key)
            for lang in LANGS:
                self.assertTrue(tr[lang].strip(), f"{key}.{lang}")
                self.assertEqual(STRINGS[lang][key], tr[lang])

    def test_placeholders_match_across_languages(self):
        for key, tr in bv.LABELS.items():
            ref = sorted(re.findall(r"{(\w+)}", tr["en"]))
            for lang in LANGS:
                self.assertEqual(sorted(re.findall(r"{(\w+)}", tr[lang])), ref, f"{key}.{lang}")

    def test_every_reason_code_has_a_template(self):
        codes = {"temp_at_limit", "temp_margin", "throughput_drop", "throughput_steady", "throughput_drift",
                 "gpu_clock_drop", "gpu_clock_steady", "gpu_clock_drift", "throttle_time", "clock_low",
                 "fan_cap_exceeded", "temp_unknown", "sustain_unknown", "insufficient_data"}
        src = (ROOT / "src/rog_monitor/benchmarks.py").read_text()
        used = set(re.findall(r'"(\w+)"', src)) & codes
        self.assertEqual(used | {"throughput_drop", "throughput_steady", "throughput_drift", "gpu_clock_drop",
                                 "gpu_clock_steady", "gpu_clock_drift"}, codes)
        for code in codes:
            self.assertIn(f"bench.v.r.{code}", bv.LABELS)

    def test_app_has_the_same_keys_and_spanish_text(self):
        js = (ROOT / "desktop/renderer/bench-detail.js").read_text()
        for key, tr in bv.LABELS.items():
            if key.startswith("bench.view."):
                continue   # terminal only
            self.assertIn(f"'{key}'", js, key)
            self.assertIn(tr["es"].replace("'", "\\'"), js, key)


class Render(unittest.TestCase):
    def test_reason_params_format_numbers(self):
        self.assertEqual(bv.reason_params({"code": "clock_low", "value": 2.345, "max": 4.9, "ratio": 47.857}),
                         {"value": "2.35", "max": "4.9", "ratio": "47.9"})
        self.assertEqual(bv.reason_params({"code": "temp_at_limit", "sensor": "cpu", "value": 98.0}),
                         {"sensor": "CPU", "value": "98"})
        self.assertEqual(bv.reason_params({"code": "fan_cap_exceeded", "fan": "cpu_fan", "value": 4600}),
                         {"fan": "cpu_fan", "value": "4600"})
        self.assertEqual(bv.fmt_num(None), "--")

    def test_unknown_reason_or_missing_param_falls_back_to_the_key(self):
        t = Translator("en")
        self.assertEqual(bv.reason_text({"code": "temp_margin"}, t), "bench.v.r.temp_margin")
        self.assertEqual(bv.reason_text({"code": "insufficient_data"}, t),
                         "No measurable temperature or throughput in this run.")

    def test_full_cpu_report_in_every_language(self):
        res = full_result(temp=98.0, b=900.0)
        res["cpu_split"] = SPLIT
        for lang in LANGS:
            with self.subTest(lang):
                t = Translator(lang)
                text = bv.render_text(res, t)
                self.assertIn(t("bench.v.throttling"), text)
                self.assertIn(t("bench.v.explain_throttling"), text)
                self.assertIn("98", text)
                self.assertIn("10 %", text)
                self.assertIn(t("bench.split.group_P"), text)
                self.assertIn(t("bench.split.unpinned"), text)
                self.assertIn(t("bench.split.avx_note"), text)
        en = bv.render_text(res, Translator("en"))
        self.assertIn("CPU temperature p50 / p95 / p99: 98 / 98 / 98 °C", en)
        self.assertIn("Throughput: 64.5 M iter/s", en)
        self.assertIn("5000 MiB/s", en)
        self.assertIn("20 M iter/s", en)
        self.assertIn("Verdict: THROTTLING", en)

    def test_headroom_stable_none_and_gpu(self):
        t = Translator("en")
        self.assertIn("Verdict: HEADROOM", bv.render_text(full_result(), t))
        self.assertIn("Verdict: STABLE", bv.render_text(full_result(temp=90.0), t))
        self.assertIn("Verdict: NO VERDICT", bv.render_text(full_result(no_temp=True, n=3), t))
        gpu = full_result(kind="gpu", temp=60.0, limit=85.0)
        gpu.pop("throughput")
        text = bv.render_text(gpu, t)
        self.assertTrue(text.startswith("GPU · 12 s × 1"))
        self.assertIn("GPU temperature p50 / p95 / p99: 60 / 60 / 60 °C", text)
        self.assertNotIn("Throughput", text)

    def test_old_result_without_verdict_or_split(self):
        text = bv.render_text({"ok": True, "kind": "cpu", "seconds": 45}, Translator("es"))
        self.assertEqual(text, "CPU · 45 s × 1")
        self.assertEqual(bv.verdict_lines(None, Translator("es")), [])
        self.assertEqual(bv.split_lines(None, Translator("es")), [])

    def test_split_only_result(self):
        text = bv.render_text({"ok": True, "kind": "cpu_split", "cpu_split": SPLIT}, Translator("en"))
        self.assertTrue(text.startswith("CPU by operation type"))
        self.assertIn("Total 26.4 s", text)
        measured = dict(SPLIT, avx={"measured": True, "compiler": "gcc"})
        text = bv.render_text({"ok": True, "kind": "cpu_split", "cpu_split": measured}, Translator("en"))
        self.assertIn("AVX measured with native code", text)
        self.assertIn("built once with gcc", text)
        self.assertNotIn("not measured", text)

    def test_native_vector_columns_and_reasons(self):
        split = dict(SPLIT, kinds=["int", "vec_scalar", "vec_avx2"], avx={"measured": True, "compiler": "clang"},
                     groups=[{"name": "all", "cpus": "0-3", "threads": 4, "pinned": True, "results": {
                         "vec_scalar": {"per_thread": 9.27, "unit": "GFLOP/s"},
                         "vec_avx2": {"per_thread": 122.6, "unit": "GFLOP/s"}}}])
        head, rows = bv.split_rows(split, Translator("en"))
        self.assertEqual(head[-2:], ["Scalar fp32", "AVX2 + FMA"])
        self.assertEqual(rows[0][-2:], ["9.3 GFLOP/s", "122.6 GFLOP/s"])
        for reason, key in (("no_compiler", "bench.split.avx_no_cc"), ("not_x86", "bench.split.avx_not_x86"),
                            ("build_failed", "bench.split.avx_failed"), ("native_code_required", "bench.split.avx_note")):
            self.assertEqual(bv.avx_note_key({"measured": False, "reason": reason}), key)

    def test_failed_without_error_text(self):
        self.assertEqual(bv.render_text({"ok": False}, Translator("en")), "The benchmark failed")


if __name__ == "__main__":
    unittest.main()
