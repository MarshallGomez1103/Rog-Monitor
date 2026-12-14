"""N-B-03: parseo de logs CSV de MangoHud (rog_monitor.fps).

Regla de oro: ante cualquier falta de dato (archivo ausente, truncado, basura,
log viejo) el resultado es None; nunca se inventa un FPS. Todo vive en
directorios temporales; HOME, la ruta de MangoHud.conf y el reloj se inyectan.
"""

import gc
import os
import shutil
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

from rog_monitor import fps

NOW = 1_800_000_000.0
# Preámbulo de info de sistema + cabecera + filas, como escribe MangoHud.
PREAMBLE = "os,cpu,gpu,ram,kernel,driver,cpuscheduler\nBazzite,i9,RTX,32000,7.2,595,bore\n"
HEADER = "fps,frametime,cpu_load,gpu_load\n"


class FpsBase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="rogfps-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.logs = self.tmp / "logs"
        self.logs.mkdir()
        self.conf = self.tmp / "MangoHud.conf"
        self.default_dir = self.tmp / "default-logs"
        for target, value in (
            ("MANGOHUD_CONF", self.conf),
            ("DEFAULT_LOG_DIR", self.default_dir),
        ):
            p = mock.patch.object(fps, target, value)
            p.start()
            self.addCleanup(p.stop)
        clock = mock.patch.object(fps.time, "time", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)

    def write_csv(self, name, text, age=0.0, folder=None):
        path = (folder or self.logs) / name
        path.write_text(text)
        os.utime(path, (NOW - age, NOW - age))
        return path


class LastFps(FpsBase):
    def test_valid_log_returns_last_row(self):
        p = self.write_csv("a.csv", PREAMBLE + HEADER + "60.2,16.6,10,50\n143.46,7.0,12,60\n")
        self.assertEqual(fps._last_fps(p), 143.5)

    def test_header_without_preamble(self):
        p = self.write_csv("a.csv", HEADER + "75,13.3,1,2\n")
        self.assertEqual(fps._last_fps(p), 75.0)

    def test_fps_column_not_first(self):
        p = self.write_csv("a.csv", "frametime, FPS ,gpu\n16.6,59.94,1\n8.3,120.04,2\n")
        self.assertEqual(fps._last_fps(p), 120.0)

    def test_missing_file_is_none(self):
        self.assertIsNone(fps._last_fps(self.logs / "no-existe.csv"))

    def test_empty_file_is_none(self):
        self.assertIsNone(fps._last_fps(self.write_csv("e.csv", "")))

    def test_header_only_is_none(self):
        p = self.write_csv("h.csv", PREAMBLE + HEADER)
        self.assertIsNone(fps._last_fps(p))

    def test_no_fps_header_is_none(self):
        p = self.write_csv("x.csv", "a,b,c\n1,2,3\n4,5,6\n")
        self.assertIsNone(fps._last_fps(p))

    def test_truncated_last_row_falls_back_to_previous_complete_row(self):
        # la última fila quedó cortada: faltan columnas -> se descarta
        p = self.write_csv("t.csv", "frametime,cpu,fps\n16.6,10,60.0\n8.3,11,")
        self.assertEqual(fps._last_fps(p), 60.0)

    def test_garbage_lines_are_skipped(self):
        p = self.write_csv("g.csv", HEADER + "90,11,1,2\nxx,yy\n\x00\x01basura\n,,,\nabc,def,ghi,jkl\n")
        self.assertEqual(fps._last_fps(p), 90.0)

    def test_only_garbage_after_header_is_none(self):
        p = self.write_csv("g.csv", HEADER + "abc,1,2,3\n???\n\n")
        self.assertIsNone(fps._last_fps(p))

    def test_non_utf8_bytes_do_not_crash(self):
        path = self.logs / "bin.csv"
        path.write_bytes(HEADER.encode() + b"\xff\xfe\xfa,1,2,3\n88,5,1,1\n")
        os.utime(path, (NOW, NOW))
        self.assertEqual(fps._last_fps(path), 88.0)

    def test_non_utf8_in_header_zone_is_none_or_value_never_raises(self):
        path = self.logs / "bin2.csv"
        path.write_bytes(b"\xff\xfe\xfd\n\xff,\xff\n")
        os.utime(path, (NOW, NOW))
        self.assertIsNone(fps._last_fps(path))

    def test_file_is_opened_once_and_closed(self):
        p = self.write_csv("c.csv", PREAMBLE + HEADER + "60,16,1,1\n")
        real_open = open
        opened = []

        def spy(*a, **kw):
            fh = real_open(*a, **kw)
            opened.append(fh)
            return fh

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            with mock.patch("builtins.open", side_effect=spy):
                self.assertEqual(fps._last_fps(p), 60.0)
            gc.collect()
        self.assertEqual(len(opened), 1)
        self.assertTrue(opened[0].closed)
        self.assertEqual([w for w in caught if issubclass(w.category, ResourceWarning)], [])

    def test_nan_inf_and_negative_are_never_reported(self):
        for bad in ("nan", "NaN", "inf", "-inf", "-5", "-0.1"):
            with self.subTest(bad=bad):
                p = self.write_csv("b.csv", HEADER + f"{bad},1,1,1\n")
                self.assertIsNone(fps._last_fps(p))

    def test_invalid_last_value_falls_back_to_previous_valid_row(self):
        p = self.write_csv("b.csv", HEADER + "72,1,1,1\nnan,1,1,1\n-3,1,1,1\ninf,1,1,1\n")
        self.assertEqual(fps._last_fps(p), 72.0)

    def test_zero_fps_is_a_valid_value(self):
        p = self.write_csv("z.csv", HEADER + "0,1,1,1\n")
        self.assertEqual(fps._last_fps(p), 0.0)

    def test_last_line_without_newline_is_discarded_as_truncated(self):
        # "6" podría ser "60.5" cortado: no se puede saber, se usa la fila anterior
        p = self.write_csv("t.csv", HEADER + "75,13,1,1\n6")
        self.assertEqual(fps._last_fps(p), 75.0)

    def test_only_truncated_row_is_none(self):
        p = self.write_csv("t.csv", HEADER + "6")
        self.assertIsNone(fps._last_fps(p))

    def test_partial_first_line_of_tail_is_not_trusted(self):
        # el tail (últimos 4096 B) arranca 2 bytes dentro de la fila: "5.5,..."
        # sería el resto de "145.5" -> no se puede usar
        row = "145.5," + "p" * 4091 + "\n"
        self.assertEqual(len(row), fps._TAIL_BYTES + 2)
        p = self.write_csv("big.csv", HEADER + "70,1,1,1\n" + row)
        self.assertIsNone(fps._last_fps(p))

    def test_only_tail_of_big_file_is_read(self):
        rows = "".join(f"{30 + i % 10},16,1,1\n" for i in range(5000))
        p = self.write_csv("big.csv", HEADER + rows + "121.0,8,1,1\n")
        self.assertGreater(p.stat().st_size, fps._TAIL_BYTES * 2)
        self.assertEqual(fps._last_fps(p), 121.0)

    def test_unreadable_path_directory_is_none(self):
        d = self.logs / "dir.csv"
        d.mkdir()
        self.assertIsNone(fps._last_fps(d))


class FreshestCsv(FpsBase):
    def test_picks_newest_by_mtime(self):
        self.write_csv("old.csv", HEADER + "1,1,1,1\n", age=3.0)
        new = self.write_csv("new.csv", HEADER + "2,1,1,1\n", age=1.0)
        self.assertEqual(fps._freshest_csv(self.logs), new)

    def test_empty_folder_is_none(self):
        self.assertIsNone(fps._freshest_csv(self.logs))

    def test_missing_folder_is_none(self):
        self.assertIsNone(fps._freshest_csv(self.tmp / "nada"))

    def test_ignores_non_csv(self):
        (self.logs / "log.txt").write_text("fps\n60\n")
        self.assertIsNone(fps._freshest_csv(self.logs))

    def test_stale_log_is_none(self):
        self.write_csv("old.csv", HEADER + "60,1,1,1\n", age=fps.FRESH_SECONDS + 1)
        self.assertIsNone(fps._freshest_csv(self.logs))

    def test_log_exactly_at_threshold_is_still_fresh(self):
        p = self.write_csv("edge.csv", HEADER + "60,1,1,1\n", age=fps.FRESH_SECONDS)
        self.assertEqual(fps._freshest_csv(self.logs), p)

    def test_glob_oserror_is_none(self):
        with mock.patch.object(Path, "glob", side_effect=PermissionError("denegado")):
            self.assertIsNone(fps._freshest_csv(self.logs))


class ConfiguredLogDir(FpsBase):
    def test_no_conf_file(self):
        self.assertIsNone(fps._configured_log_dir())

    def test_conf_without_output_folder(self):
        self.conf.write_text("fps\ncpu_stats\n# output_folder=/tmp/x\n")
        self.assertIsNone(fps._configured_log_dir())

    def test_conf_with_empty_output_folder(self):
        self.conf.write_text("output_folder=\n")
        self.assertIsNone(fps._configured_log_dir())

    def test_conf_with_output_folder(self):
        self.conf.write_text(f"fps\n  output_folder = ignorado\noutput_folder={self.logs}\n")
        # la 2.ª línea tiene espacios alrededor del '=' y no cuenta como clave válida
        self.assertEqual(fps._configured_log_dir(), self.logs)

    def test_output_folder_expands_home(self):
        self.conf.write_text("output_folder=~/mi-log\n")
        with mock.patch.dict(os.environ, {"HOME": str(self.tmp)}):
            self.assertEqual(fps._configured_log_dir(), self.tmp / "mi-log")

    def test_conf_unreadable_is_none(self):
        self.conf.mkdir()  # read_text sobre un directorio -> OSError
        self.assertIsNone(fps._configured_log_dir())


class ReadFps(FpsBase):
    def test_reads_from_configured_folder(self):
        self.conf.write_text(f"output_folder={self.logs}\n")
        self.write_csv("run.csv", PREAMBLE + HEADER + "59.96,16.7,1,1\n")
        self.assertEqual(fps.read_fps(), 60.0)

    def test_falls_back_to_default_folder_without_conf(self):
        self.default_dir.mkdir()
        self.write_csv("run.csv", HEADER + "144,6.9,1,1\n", folder=self.default_dir)
        self.assertEqual(fps.read_fps(), 144.0)

    def test_configured_folder_wins_over_default(self):
        self.default_dir.mkdir()
        self.write_csv("d.csv", HEADER + "10,1,1,1\n", folder=self.default_dir)
        self.write_csv("c.csv", HEADER + "99,1,1,1\n")
        self.conf.write_text(f"output_folder={self.logs}\n")
        self.assertEqual(fps.read_fps(), 99.0)

    def test_no_logs_anywhere_is_none(self):
        self.assertIsNone(fps.read_fps())

    def test_stale_log_is_none_never_last_known_value(self):
        self.conf.write_text(f"output_folder={self.logs}\n")
        self.write_csv("run.csv", HEADER + "144,6.9,1,1\n", age=60)
        self.assertIsNone(fps.read_fps())

    def test_fresh_but_truncated_log_is_none(self):
        self.conf.write_text(f"output_folder={self.logs}\n")
        self.write_csv("run.csv", PREAMBLE)  # sin cabecera fps ni filas
        self.assertIsNone(fps.read_fps())

    def test_configured_folder_missing_does_not_fall_back_to_default(self):
        self.default_dir.mkdir()
        self.write_csv("d.csv", HEADER + "10,1,1,1\n", folder=self.default_dir)
        self.conf.write_text(f"output_folder={self.tmp / 'borrada'}\n")
        self.assertIsNone(fps.read_fps())


# --------------------------------------------------------------------------- 1% low

LOW_HEADER = "fps,frametime,cpu_load,gpu_load,elapsed\n"


def low_rows(frametimes, step_ms=100, t0_ns=0, elapsed=True):
    """MangoHud rows with `elapsed` in ns (one every step_ms) or without that column."""
    out = []
    for i, ft in enumerate(frametimes):
        fpsv = 1000.0 / ft if isinstance(ft, (int, float)) and ft > 0 else 0
        cells = [f"{fpsv:.2f}", str(ft), "10", "90"]
        if elapsed:
            cells.append(str(t0_ns + i * step_ms * 1_000_000))
        out.append(",".join(cells))
    return "\n".join(out) + "\n"


class Low1FromCsv(FpsBase):
    def test_hundred_steady_rows_give_the_steady_fps(self):
        p = self.write_csv("a.csv", PREAMBLE + LOW_HEADER + low_rows([10.0] * 100))
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_slowest_one_percent_is_averaged(self):
        # 200 rows: k = 2 -> mean of 40 ms and 60 ms = 50 ms -> 20 FPS
        fts = [8.0] * 198 + [40.0, 60.0]
        p = self.write_csv("a.csv", PREAMBLE + LOW_HEADER + low_rows(fts, step_ms=50))
        self.assertEqual(fps._low1_from_csv(p), 20.0)

    def test_window_is_the_last_ten_seconds_once_there_are_enough_rows(self):
        # an old hitch (> 10 s ago) does not count if the recent window already has 100 rows
        fts = [100.0] + [10.0] * 150  # 100 ms per row: the hitch is 15 s back
        p = self.write_csv("a.csv", LOW_HEADER + low_rows(fts, step_ms=100))
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_window_grows_back_to_min_rows_at_slow_log_interval(self):
        # log_interval=500 (what the app configures): 10 s are 20 rows, it extends
        # up to 100 rows (50 s) without going past 60 s
        fts = [25.0] + [10.0] * 99
        p = self.write_csv("a.csv", LOW_HEADER + low_rows(fts, step_ms=500))
        self.assertEqual(fps._low1_from_csv(p), 40.0)

    def test_rows_older_than_max_span_never_count(self):
        # 100 rows every 1 s = 99 s of log: only 61 fit in 60 s -> None
        p = self.write_csv("a.csv", LOW_HEADER + low_rows([10.0] * 100, step_ms=1000))
        self.assertIsNone(fps._low1_from_csv(p))

    def test_too_few_rows_is_none(self):
        p = self.write_csv("a.csv", PREAMBLE + LOW_HEADER + low_rows([10.0] * 99))
        self.assertIsNone(fps._low1_from_csv(p))

    def test_no_frametime_column_is_none(self):
        rows = "".join(f"{60 + i % 3},10,90\n" for i in range(300))
        p = self.write_csv("a.csv", PREAMBLE + "fps,cpu_load,gpu_load\n" + rows)
        self.assertIsNone(fps._low1_from_csv(p))

    def test_without_elapsed_uses_the_last_min_rows(self):
        fts = [50.0] * 20 + [10.0] * 99 + [20.0]
        p = self.write_csv("a.csv", HEADER.replace("\n", "") + "\n" + low_rows(fts, elapsed=False))
        self.assertEqual(fps._low1_from_csv(p), 50.0)  # worst of the last 100 = 20 ms

    def test_preamble_numbers_are_not_rows(self):
        # the preamble has a number in the frametime column: it is not a sample
        pre = "os,frametime_hint\nBazzite,999\n"
        p = self.write_csv("a.csv", pre + LOW_HEADER + low_rows([10.0] * 100))
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_nan_inf_zero_negative_and_garbage_are_skipped(self):
        bad = "\n".join(f"60,{v},1,1,{i}" for i, v in
                        enumerate(("nan", "inf", "-inf", "0", "-3", "abc", "")))
        p = self.write_csv("a.csv", LOW_HEADER + bad + "\n" + low_rows([10.0] * 99, t0_ns=10))
        self.assertIsNone(fps._low1_from_csv(p))  # 99 valid: does not reach the minimum
        p = self.write_csv("b.csv", LOW_HEADER + bad + "\n" + low_rows([10.0] * 100, t0_ns=10))
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_nan_elapsed_falls_back_to_row_count(self):
        body = low_rows([10.0] * 99) + "100,10.0,1,1,nan\n"
        p = self.write_csv("a.csv", LOW_HEADER + body)
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_partial_last_line_is_dropped(self):
        # "9" could be a truncated "99.5": it does not count as a 9 ms sample
        p = self.write_csv("a.csv", LOW_HEADER + low_rows([20.0] * 100) + "50,9")
        self.assertEqual(fps._low1_from_csv(p), 50.0)

    def test_partial_first_line_of_tail_is_dropped(self):
        rows = low_rows([10.0] * 2000)
        p = self.write_csv("big.csv", PREAMBLE + LOW_HEADER + rows)
        self.assertGreater(p.stat().st_size, fps._LOW1_TAIL_BYTES)
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_out_of_order_elapsed_stops_the_window(self):
        # a row with an elapsed larger than the last one (rewritten log) cuts the window
        body = low_rows([10.0], t0_ns=999_000_000_000) + low_rows([10.0] * 100)
        p = self.write_csv("a.csv", LOW_HEADER + body)
        self.assertEqual(fps._low1_from_csv(p), 100.0)

    def test_header_only_and_missing_file_are_none(self):
        self.assertIsNone(fps._low1_from_csv(self.write_csv("h.csv", PREAMBLE + LOW_HEADER)))
        self.assertIsNone(fps._low1_from_csv(self.logs / "missing.csv"))


class ReadFpsLow1(FpsBase):
    def setUp(self):
        super().setUp()
        fps._low1_cache.clear()
        self.addCleanup(fps._low1_cache.clear)
        self.mono = [100.0]
        p = mock.patch.object(fps.time, "monotonic", side_effect=lambda: self.mono[0])
        p.start()
        self.addCleanup(p.stop)
        self.conf.write_text(f"output_folder={self.logs}\n")

    def test_reads_the_freshest_log(self):
        self.write_csv("run.csv", PREAMBLE + LOW_HEADER + low_rows([16.0] * 100))
        self.assertEqual(fps.read_fps_low1(), 62.5)

    def test_no_fresh_log_is_none(self):
        self.write_csv("run.csv", LOW_HEADER + low_rows([16.0] * 100), age=60)
        self.assertIsNone(fps.read_fps_low1())

    def test_result_is_cached_for_the_ttl(self):
        self.write_csv("run.csv", LOW_HEADER + low_rows([16.0] * 100))
        with mock.patch.object(fps, "_low1_from_csv", wraps=fps._low1_from_csv) as spy:
            self.assertEqual(fps.read_fps_low1(), 62.5)
            self.mono[0] += fps.LOW1_TTL_S / 2
            self.write_csv("run.csv", LOW_HEADER + low_rows([20.0] * 100))
            self.assertEqual(fps.read_fps_low1(), 62.5)  # still cached
            self.assertEqual(spy.call_count, 1)
            self.mono[0] += fps.LOW1_TTL_S
            self.assertEqual(fps.read_fps_low1(), 50.0)
            self.assertEqual(spy.call_count, 2)


if __name__ == "__main__":
    unittest.main()
