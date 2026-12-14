"""History graphs: fixed scales, one-line titles, real time span, responsive layout."""

import io
import unittest
from collections import deque
from unittest import mock

from rich.cells import cell_len
from rich.console import Console

from rog_monitor import graph, ui
from rog_monitor.history import Series
from rog_monitor.i18n import STRINGS, Translator

NOW = 10_000.0
SPEC = {s[1]: s for s in ui.GRAPHS}
# Not drawn in the History panel any more (only CPU/GPU temperature and usage), but
# _graph_block keeps the watts scale (hi None) and a plain 0-100 % scale: still checked here.
SPEC.update(cpu_power=("cpu_power_graph", "cpu_power", "graph_power", 0, None),
            ram_used=("ram_usage_graph", "ram_used", "graph_power", 0, 100))
PREFIX = 5  # y-axis label column


def timed(values, now=NOW, step=1.0, max_seconds=900):
    """Series whose samples end `step` s before `now`, one per `step` seconds."""
    s = Series(max_seconds)
    n = len(values)
    s.samples = deque((now - (n - i) * step, None if v is None else float(v))
                      for i, v in enumerate(values))
    return s


def block_lines(key, serie, width, lang="en"):
    console = Console(width=width, file=io.StringIO(), color_system=None)
    block = ui._graph_block(Translator(lang), SPEC[key], serie, width, ui.THEMES["rog"], NOW)
    console.print(block)
    return console.file.getvalue().splitlines()


def chart_rows(lines):
    return [ln[PREFIX:] for ln in lines[1:5]]


def top_row(rows, col):
    """Index (0 = highest) of the first filled cell in a column, None if blank."""
    for i, row in enumerate(rows):
        if row[col] not in " " + graph.GAP:
            return i
    return None


class FixedScale(unittest.TestCase):
    def assert_flat(self, key, values, width=60):
        lines = block_lines(key, timed(values), width)
        rows = chart_rows(lines)
        tops = {top_row(rows, c) for c in range(len(rows[0])) if top_row(rows, c) is not None}
        self.assertEqual(len(tops), 1, rows)  # every column reaches the same row
        return rows, tops.pop(), lines

    def test_flat_cpu_temp_stays_in_the_bottom_rows(self):
        rows, top, lines = self.assert_flat("cpu_temp", [48, 50] * 50)
        self.assertEqual(top, 2)  # 48-50 C on 30-100 C: third row from the top, never row 0
        self.assertTrue(lines[1].startswith(" 100 "), lines[1])
        self.assertTrue(lines[4].startswith("  30 "), lines[4])

    def test_flat_ram_percent_stays_in_the_bottom_rows(self):
        rows, top, lines = self.assert_flat("ram_used", [19, 20] * 50)
        self.assertEqual(top, 3)  # 19-20 % on 0-100 %: only the bottom row
        self.assertTrue(lines[1].startswith(" 100 "), lines[1])
        self.assertTrue(lines[4].startswith("   0 "), lines[4])

    def test_values_outside_the_scale_are_clamped(self):
        rows = graph.render([10, 200], 2, height=4, lo=30, hi=100)
        self.assertEqual([r[0] for r in rows], [" ", " ", " ", graph.BLOCKS[1]])
        self.assertEqual([r[1] for r in rows], [graph.BLOCKS[8]] * 4)

    def test_idle_watts_are_not_pinned_to_the_bottom_row(self):
        lines = block_lines("cpu_power", timed([16, 18] * 50), 60)
        rows = chart_rows(lines)
        self.assertTrue(all(top_row(rows, c) == 2 for c in range(len(rows[0]))), rows)
        self.assertTrue(lines[1].startswith("  60 "), lines[1])  # 60 W floor
        self.assertTrue(lines[4].startswith("   0 "), lines[4])

    def test_watts_scale_grows_past_the_floor(self):
        lines = block_lines("cpu_power", timed([16, 95] * 50), 60)
        self.assertTrue(lines[1].startswith("  95 "), lines[1])


class RealSpan(unittest.TestCase):
    def axis(self, n, width=60, **kw):
        return block_lines("cpu_temp", timed([50] * n, **kw), width)[5]

    def test_seconds_under_a_minute(self):
        self.assertIn("-40 s", self.axis(40))

    def test_minutes_while_accumulating_and_when_full(self):
        self.assertIn("-6 min", self.axis(360))
        self.assertIn("-15 min", self.axis(900))

    def test_span_follows_timestamps_not_sample_count(self):
        self.assertIn("-10 min", self.axis(60, step=10.0))

    def test_axis_ends_with_now_and_fits_the_graph(self):
        for lang in STRINGS:
            axis = block_lines("cpu_temp", timed([50] * 40), 60, lang=lang)[5]
            self.assertTrue(axis.rstrip().endswith(Translator(lang)("graph_now")), axis)
            self.assertLessEqual(cell_len(axis), 60)

    def test_samples_older_than_the_retention_window_do_not_count(self):
        s = timed([10, 20, 30])
        s.samples.appendleft((NOW - 5000, 99.0))  # stale: pruned only on the next push
        lines = block_lines("cpu_temp", s, 80)
        self.assertIn("-3 s", lines[5])
        self.assertIn("max 30", lines[0])

    def test_resample_spreads_the_span_over_the_width(self):
        out = graph.resample([(0.0, 1.0), (1.0, 3.0), (2.0, 5.0), (3.0, 7.0)], 4.0, 2)
        self.assertEqual(out, [2.0, 6.0])  # bucket means: (1,3) (5,7)

    def test_resample_holds_the_previous_value_over_empty_buckets(self):
        out = graph.resample([(0.0, 1.0), (10.0, 5.0)], 10.0, 6)
        self.assertEqual(out, [1.0, 1.0, 1.0, 1.0, 1.0, 5.0])

    def test_resample_all_none_bucket_is_a_gap(self):
        out = graph.resample([(0.0, 1.0), (1.0, None), (2.0, 3.0)], 2.0, 3)
        self.assertEqual(out, [1.0, None, 3.0])

    def test_span_text(self):
        self.assertEqual(graph.span_text(40.2), "-40 s")
        self.assertEqual(graph.span_text(360), "-6 min")
        self.assertEqual(graph.span_text(900.4), "-15 min")
        self.assertEqual(graph.span_text(0.2), "")


class Title(unittest.TestCase):
    def test_stats_cover_only_the_shown_window(self):
        lines = block_lines("cpu_temp", timed([55, 61, 71, 61]), 80)
        self.assertEqual(lines[0].rstrip(), "CPU °C  61  min 55  avg 62  max 71")

    def test_title_never_wraps_and_fits_the_width(self):
        for lang in STRINGS:
            for width in (40, 60, 120):
                with self.subTest(lang=lang, width=width):
                    lines = block_lines("cpu_temp", timed([55, 62, 71] * 30), width, lang=lang)
                    self.assertEqual(len(lines), 6)  # title + 4 rows + axis
                    self.assertTrue(all(cell_len(ln) <= width for ln in lines), lines)

    def test_title_drops_stats_from_the_right_then_ellipsizes(self):
        serie = timed([55, 62, 71] * 30)
        title = block_lines("cpu_temp", serie, 30)[0].rstrip()
        self.assertEqual(title, "CPU °C  71  min 55  avg 63")
        # an unknown key is printed as is: a name longer than the graph must be cut with "…"
        SPEC["long"] = ("a_title_longer_than_the_graph", "long", "graph_cpu", 0, 100)
        self.addCleanup(SPEC.pop, "long")
        tiny = block_lines("long", serie, 20)[0]
        self.assertLessEqual(cell_len(tiny), 20)
        self.assertTrue(tiny.rstrip().endswith("…"), tiny)

    def test_one_sample_renders_without_stats(self):
        lines = block_lines("cpu_temp", timed([49]), 60)
        self.assertEqual(len(lines), 6)
        self.assertEqual(lines[0].rstrip(), "CPU °C  49")
        self.assertTrue(lines[5].rstrip().endswith("now"), lines[5])
        self.assertNotIn("-", lines[5])  # no span printed for a single sample
        rows = chart_rows(lines)
        self.assertEqual([c for c in range(len(rows[0])) if top_row(rows, c) is not None],
                         [len(rows[0]) - 1])  # one column, at the right edge

    def test_gaps_render_as_the_gap_marker(self):
        lines = block_lines("gpu_temp", timed([40, None, None, 44] * 10), 60)
        rows = chart_rows(lines)
        self.assertGreater(rows[3].count(graph.GAP), 0)
        self.assertEqual("".join(rows[:3]).count(graph.GAP), 0)

    def test_gap_last_value_is_not_shown_as_current(self):
        lines = block_lines("gpu_temp", timed([40, 41, None]), 60)
        self.assertEqual(lines[0].rstrip(), "GPU °C  min 40  avg 40  max 41")


def full_state(n=60):
    values = {"cpu_temp": 50, "gpu_temp": 45, "cpu_usage": 20, "gpu_util": 10,
              "cpu_power": 16, "gpu_power": 4, "ram_used": 19}
    return {"series": {k: timed([v] * n) for k, v in values.items()}}


def panel_lines(state, width, lang="en"):
    console = Console(width=width, file=io.StringIO(), color_system=None)
    with mock.patch("rog_monitor.ui.time.monotonic", return_value=NOW):
        console.print(ui.history_panel(state, Translator(lang), ui.THEMES["rog"], width))
    return console.file.getvalue().splitlines()


class Layout(unittest.TestCase):
    TITLES = ["CPU °C", "CPU %", "GPU °C", "GPU %"]

    def graphs_on_title_lines(self, lines):
        return [sum(ln.count(t) for t in self.TITLES) for ln in lines]

    def test_columns_per_width(self):
        for width, cols in ((60, 2), (99, 2), (100, 4), (139, 4), (140, 4), (200, 4)):
            with self.subTest(width=width):
                lines = panel_lines(full_state(), width)
                self.assertEqual(max(self.graphs_on_title_lines(lines)), cols)
                self.assertTrue(all(cell_len(ln) <= width for ln in lines))

    def test_panel_height_in_rows(self):
        for width in (60, 80, 100, 120, 140, 200):
            with self.subTest(width=width):
                self.assertEqual(len(panel_lines(full_state(), width)), 8)

    def test_only_the_four_graphs_in_order(self):
        text = "\n".join(panel_lines(full_state(), 200))
        self.assertEqual(self.graphs_on_title_lines(text.splitlines()).count(4), 1)
        first_row = next(ln for ln in text.splitlines() if "CPU °C" in ln)
        for before, after in zip(self.TITLES, self.TITLES[1:]):
            self.assertLess(first_row.index(before), first_row.index(after))
        for gone in ("CPU W", "GPU W", "RAM %"):
            self.assertNotIn(gone, text)

    def test_narrow_terminals_show_the_cpu_row_then_the_gpu_row(self):
        text = "\n".join(panel_lines(full_state(), 80))
        self.assertIn("CPU °C", text)
        self.assertIn("CPU %", text)
        self.assertNotIn("GPU °C", text)
        console = Console(width=80, file=io.StringIO(), color_system=None)
        with mock.patch("rog_monitor.ui.time.monotonic", return_value=NOW):
            console.print(ui.history_panel(full_state(), Translator("en"), ui.THEMES["rog"], 80, 2))
        grid = console.file.getvalue()
        self.assertEqual(len(grid.splitlines()), 14)  # 2x2: CPU row, GPU row
        self.assertLess(grid.index("CPU %"), grid.index("GPU °C"))

    def test_series_without_data_keep_their_slot(self):
        state = full_state()
        state["series"]["gpu_temp"] = timed([None, None])
        state["series"]["gpu_util"] = timed([None])
        lines = panel_lines(state, 200)
        title = next(ln for ln in lines if "CPU °C" in ln)
        self.assertIn("GPU °C  N/A", title)
        self.assertIn("GPU %  N/A", title)

    def test_missing_optional_series_do_not_raise(self):
        state = {"series": {"cpu_temp": timed([50]), "gpu_temp": Series(900)}}
        text = "\n".join(panel_lines(state, 120))
        self.assertIn("CPU °C", text)
        self.assertIn("GPU %  N/A", text)


if __name__ == "__main__":
    unittest.main()
