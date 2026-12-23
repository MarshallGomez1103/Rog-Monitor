"""Unit tests for scripts/visual-regression.py (pure Python stdlib)."""

import importlib.util
import io
import pathlib
import struct
import tempfile
import unittest
from unittest import mock
import zlib

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT_PATH = REPO_ROOT / "scripts" / "visual-regression.py"


def _load_vr_module():
    spec = importlib.util.spec_from_file_location("visual_regression", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    import sys
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


VR = _load_vr_module()


def _solid_rgba(width: int, height: int, color: tuple[int, int, int, int]) -> bytes:
    return bytes(color) * (width * height)


def _encode_filtered_rgba_png(width: int, height: int, rgba: bytes, filter_type: int) -> bytes:
    """Encode RGBA bytes using a specific PNG scanline filter (0..4) for decoder tests."""
    stride = width * 4
    bpp = 4
    rows = bytearray()
    prev = bytearray(stride)
    for y in range(height):
        row = rgba[y * stride : (y + 1) * stride]
        rows.append(filter_type)
        for i in range(stride):
            x = row[i]
            a = row[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if filter_type == 0:
                pred = 0
            elif filter_type == 1:
                pred = a
            elif filter_type == 2:
                pred = b
            elif filter_type == 3:
                pred = (a + b) >> 1
            elif filter_type == 4:
                pred = VR._paeth(a, b, c)
            else:
                raise ValueError(filter_type)
            rows.append((x - pred) & 0xFF)
        prev = bytearray(row)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows))
    return (
        VR.PNG_SIG
        + VR._png_chunk(b"IHDR", ihdr)
        + VR._png_chunk(b"IDAT", idat)
        + VR._png_chunk(b"IEND", b"")
    )


def _encode_palette_png(width: int, height: int, indices: bytes, palette: bytes, trns: bytes) -> bytes:
    stride = width
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        rows.extend(indices[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0)
    idat = zlib.compress(bytes(rows))
    return (
        VR.PNG_SIG
        + VR._png_chunk(b"IHDR", ihdr)
        + VR._png_chunk(b"PLTE", palette)
        + VR._png_chunk(b"tRNS", trns)
        + VR._png_chunk(b"IDAT", idat)
        + VR._png_chunk(b"IEND", b"")
    )


def _valid_metrics(page: str) -> dict:
    return {
        "has_v25_main": True,
        "main_scroll_height": 700,
        "main_client_height": 722,
        "doc_scroll_height": 768,
        "inner_height": 768,
        "page_active": True,
        "page_text_len": 120,
        "svg_chart_count": 7 if page == "sum" else 0,
        "cred_link_cards": 4 if page == "cred" else 0,
        "wrapped_metrics": [],
        "horizontal_overflows": [],
        "errors": [],
    }


class ScenarioMatrixTests(unittest.TestCase):
    def test_build_scenarios_covers_all_24_pages_and_76_cases(self):
        scenarios = VR.build_scenarios()
        demo_scenarios = [s for s in scenarios if s.fixture == "v25-demo"]
        self.assertEqual(len(demo_scenarios), 75)
        names = [s.name for s in demo_scenarios]
        self.assertEqual(len(set(names)), 75)

        expected_pages = {"sum", "cpu", "mem", "g0", "g1", "d0", "d1", "wifi", "eth", "ts", "wg", "cred"}
        expected_pages |= {"fan1", "thermal", "bat", "energy", "procs", "svc", "info",
                           "ev", "light", "bench", "srv", "map"}
        self.assertEqual({s.page for s in demo_scenarios}, expected_pages)
        for page in expected_pages:
            cases_1366 = [s for s in demo_scenarios if s.page == page and (s.width, s.height) == (1366, 768)]
            self.assertEqual({s.theme for s in cases_1366}, {"neon", "dark", "light"}, page)

        sum_1080 = [s for s in demo_scenarios if s.page == "sum" and (s.width, s.height) == (1920, 1080)]
        self.assertEqual({s.theme for s in sum_1080}, {"neon", "dark", "light"})

    def test_build_scenarios_includes_extreme_case(self):
        scenarios = VR.build_scenarios()
        self.assertEqual(len(scenarios), 76)
        self.assertEqual(len({s.name for s in scenarios}), 76)
        extreme = [s for s in scenarios if s.fixture == "v25-extreme"]
        self.assertEqual(len(extreme), 1)
        self.assertEqual(extreme[0].name, "sum-neon-extreme-1366x768")
        self.assertEqual(
            (extreme[0].page, extreme[0].theme, extreme[0].width, extreme[0].height),
            ("sum", "neon", 1366, 768),
        )


class PngCodecAndDiffTests(unittest.TestCase):
    def test_decode_supports_all_png_filters_and_palette(self):
        w, h = 6, 4
        rgba = bytearray()
        for y in range(h):
            for x in range(w):
                rgba.extend(((x * 37 + y * 13) & 0xFF, (x * 19 + y * 53) & 0xFF, (x + y * 29) & 0xFF, 255))
        raw_rgba = bytes(rgba)

        for flt in range(5):
            encoded = _encode_filtered_rgba_png(w, h, raw_rgba, flt)
            dw, dh, decoded = VR.decode_png(encoded)
            self.assertEqual((dw, dh), (w, h))
            self.assertEqual(decoded, raw_rgba, f"filter {flt} mismatch")

        pal_png = _encode_palette_png(2, 2, bytes([0, 1, 1, 0]), bytes([10, 20, 30, 200, 100, 50]), bytes([255, 128]))
        pw, ph, prgba = VR.decode_png(pal_png)
        self.assertEqual((pw, ph), (2, 2))
        self.assertEqual(prgba, bytes([10, 20, 30, 255, 200, 100, 50, 128, 200, 100, 50, 128, 10, 20, 30, 255]))

        gray_ihdr = struct.pack(">IIBBBBB", 2, 1, 8, 0, 0, 0, 0)
        gray_idat = zlib.compress(bytes([0, 42, 200]))
        gray_png = VR.PNG_SIG + VR._png_chunk(b"IHDR", gray_ihdr) + VR._png_chunk(b"IDAT", gray_idat) + VR._png_chunk(b"IEND", b"")
        gw, gh, grgba = VR.decode_png(gray_png)
        self.assertEqual((gw, gh), (2, 1))
        self.assertEqual(grgba, bytes([42, 42, 42, 255, 200, 200, 200, 255]))

    def test_diff_identical_and_subtle_jitter_pass_at_zero_percent(self):
        w, h = 10, 10
        base_rgba = _solid_rgba(w, h, (20, 40, 60, 255))
        cand_jitter = bytearray(base_rgba)
        # <= 3 LSB channel jitter across several pixels should still yield 0.0% diff.
        cand_jitter[0] = 23
        cand_jitter[5] = 38
        cand_jitter[10] = 62

        base_png = VR.encode_rgba_png(w, h, base_rgba)
        cand_png = VR.encode_rgba_png(w, h, bytes(cand_jitter))

        res_same = VR.diff_png_bytes(base_png, base_png, threshold_pct=1.0)
        self.assertTrue(res_same.passed)
        self.assertEqual(res_same.diff_pct, 0.0)

        res_jitter = VR.diff_png_bytes(cand_png, base_png, threshold_pct=1.0)
        self.assertTrue(res_jitter.passed)
        self.assertEqual(res_jitter.diff_pct, 0.0)
        self.assertEqual(res_jitter.changed_pixels, 0)

    def test_diff_block_over_threshold_and_dimension_mismatch_fail(self):
        w, h = 10, 10
        base_rgba = _solid_rgba(w, h, (0, 0, 0, 255))
        cand_rgba = bytearray(base_rgba)
        for px in range(10):  # 10 / 100 = 10.0%
            cand_rgba[px * 4 : px * 4 + 4] = bytes((255, 255, 255, 255))

        base_png = VR.encode_rgba_png(w, h, base_rgba)
        cand_png = VR.encode_rgba_png(w, h, bytes(cand_rgba))

        res = VR.diff_png_bytes(cand_png, base_png, threshold_pct=1.0, write_diff=True)
        self.assertFalse(res.passed)
        self.assertAlmostEqual(res.diff_pct, 10.0, places=3)
        self.assertEqual(res.changed_pixels, 10)
        self.assertIsNotNone(res.diff_png)
        dw, dh, _ = VR.decode_png(res.diff_png)
        self.assertEqual((dw, dh), (w, h))

        other_png = VR.encode_rgba_png(12, 10, _solid_rgba(12, 10, (0, 0, 0, 255)))
        mismatch = VR.diff_png_bytes(other_png, base_png, threshold_pct=1.0)
        self.assertFalse(mismatch.passed)
        self.assertTrue(mismatch.size_mismatch)


class DomAssertionsTests(unittest.TestCase):
    def test_evaluate_dom_assertions_accepts_valid_and_rejects_overflow_or_errors(self):
        sum_sc = VR.Scenario("sum-neon-1366x768", "sum", "neon", 1366, 768)
        cred_sc = VR.Scenario("cred-neon-1366x768", "cred", "neon", 1366, 768)

        ok_sum, reasons_sum = VR.evaluate_dom_assertions(sum_sc, _valid_metrics("sum"))
        self.assertTrue(ok_sum, reasons_sum)

        ok_cred, reasons_cred = VR.evaluate_dom_assertions(cred_sc, _valid_metrics("cred"))
        self.assertTrue(ok_cred, reasons_cred)

        overflow_main = _valid_metrics("sum")
        overflow_main["main_scroll_height"] = 760
        overflow_main["main_client_height"] = 720
        ok_ov, reasons_ov = VR.evaluate_dom_assertions(sum_sc, overflow_main)
        self.assertFalse(ok_ov)
        self.assertTrue(any("overflow" in r for r in reasons_ov))

        # Detail pages allow vertical scroll inside #v25-main while still rejecting horizontal overflow/errors.
        cpu_sc = VR.Scenario("cpu-neon-1366x768", "cpu", "neon", 1366, 768)
        detail_scroll = _valid_metrics("cpu")
        detail_scroll["main_scroll_height"] = 1400
        detail_scroll["main_client_height"] = 720
        ok_det, reasons_det = VR.evaluate_dom_assertions(cpu_sc, detail_scroll)
        self.assertTrue(ok_det, reasons_det)

        detail_scroll["blank_tail"] = 900
        ok_tail, reasons_tail = VR.evaluate_dom_assertions(cpu_sc, detail_scroll)
        self.assertFalse(ok_tail)
        self.assertTrue(any("past its content" in r for r in reasons_tail))

        overflow_doc = _valid_metrics("sum")
        overflow_doc["doc_scroll_height"] = 800
        ok_doc, reasons_doc = VR.evaluate_dom_assertions(sum_sc, overflow_doc)
        self.assertFalse(ok_doc)
        self.assertTrue(any("document vertical overflow" in r for r in reasons_doc))

        js_err = _valid_metrics("sum")
        js_err["errors"] = ["TypeError: undefined"]
        ok_err, reasons_err = VR.evaluate_dom_assertions(sum_sc, js_err)
        self.assertFalse(ok_err)
        self.assertTrue(any("errors" in r for r in reasons_err))

        missing_svg = _valid_metrics("sum")
        missing_svg["svg_chart_count"] = 0
        self.assertFalse(VR.evaluate_dom_assertions(sum_sc, missing_svg)[0])

        bad_cred = _valid_metrics("cred")
        bad_cred["cred_link_cards"] = 3
        self.assertFalse(VR.evaluate_dom_assertions(cred_sc, bad_cred)[0])

        wrapped = _valid_metrics("sum")
        wrapped["wrapped_metrics"] = [".v25-sum-fan-pct: 100 %"]
        ok_wrap, reasons_wrap = VR.evaluate_dom_assertions(sum_sc, wrapped)
        self.assertFalse(ok_wrap)
        self.assertTrue(any("wrapped" in r for r in reasons_wrap))

        h_over = _valid_metrics("sum")
        h_over["horizontal_overflows"] = [".v25-sum-card (300 > 280)"]
        ok_hover, reasons_hover = VR.evaluate_dom_assertions(sum_sc, h_over)
        self.assertFalse(ok_hover)
        self.assertTrue(any("horizontal overflow" in r for r in reasons_hover))


class CliCompareModeTests(unittest.TestCase):
    def _fake_outcomes(self, png_bytes: bytes) -> list:
        return [
            VR.RenderOutcome(sc, png_bytes, _valid_metrics(sc.page), [])
            for sc in VR.build_scenarios()
        ]

    def test_compare_missing_baseline_fails_unless_allowed_and_passes_within_threshold(self):
        png_base = VR.encode_rgba_png(8, 8, _solid_rgba(8, 8, (10, 20, 30, 255)))
        png_changed = VR.encode_rgba_png(8, 8, _solid_rgba(8, 8, (250, 20, 30, 255)))
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = pathlib.Path(tmp)
            bdir = tmp_path / "baselines"
            out_dir = tmp_path / "out"

            with mock.patch("sys.stdout", new_callable=io.StringIO), \
                 mock.patch.object(VR, "find_chromium_binary", return_value=pathlib.Path("/fake/chrome")), \
                 mock.patch.object(VR, "run_chromium", return_value=self._fake_outcomes(png_base)):
                rc_missing = VR.main([
                    "--engine", "chromium",
                    "--baseline-dir", str(bdir),
                    "--out", str(out_dir),
                    "--compare",
                ])
                self.assertEqual(rc_missing, 1)

                rc_allowed = VR.main([
                    "--engine", "chromium",
                    "--baseline-dir", str(bdir),
                    "--out", str(out_dir),
                    "--allow-missing-baselines",
                ])
                self.assertEqual(rc_allowed, 0)

                rc_update = VR.main([
                    "--engine", "chromium",
                    "--baseline-dir", str(bdir),
                    "--update-baselines",
                ])
                self.assertEqual(rc_update, 0)

                rc_pass = VR.main([
                    "--engine", "chromium",
                    "--baseline-dir", str(bdir),
                    "--out", str(out_dir),
                    "--threshold", "1.0",
                ])
                self.assertEqual(rc_pass, 0)

            with mock.patch("sys.stdout", new_callable=io.StringIO), \
                 mock.patch.object(VR, "find_chromium_binary", return_value=pathlib.Path("/fake/chrome")), \
                 mock.patch.object(VR, "run_chromium", return_value=self._fake_outcomes(png_changed)):
                rc_fail = VR.main([
                    "--engine", "chromium",
                    "--baseline-dir", str(bdir),
                    "--out", str(out_dir),
                    "--threshold", "1.0",
                    "--write-diffs",
                ])
                self.assertEqual(rc_fail, 1)
                self.assertTrue((out_dir / "sum-neon-1366x768.diff.png").is_file())

    def test_missing_engine_exits_with_code_two(self):
        with mock.patch("sys.stderr", new_callable=io.StringIO):
            rc = VR.main(["--engine", "chromium", "--chrome-bin", "/nonexistent/chrome-bin"])
        self.assertEqual(rc, 2)


if __name__ == "__main__":
    unittest.main()
