"""build() sobre el fixture a varios anchos, estado 'sin sensores' y terminal pequeña."""

import copy
import io
import json
import time
import unittest
from pathlib import Path

from rich.cells import cell_len
from rich.console import Console

from rog_monitor import ui
from rog_monitor.app import BOUND_KEYS
from rog_monitor.history import Series
from rog_monitor.i18n import STRINGS, Translator

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "snapshot-v1.json"


def fixture_state() -> dict:
    """Snapshot v1 + las claves que sólo existen en la TUI (Series, tema, overlays)."""
    state = json.loads(FIXTURE.read_text())
    series = {}
    for name, values in state["series"].items():
        series[name] = Series(900)
        for v in values:
            series[name].push(v)
    state.update(series=series, theme="rog", help_visible=False,
                 events_visible=False, message="")
    return state


def render(state, width, height=40, lang="es") -> str:
    console = Console(width=width, height=height, file=io.StringIO(), force_terminal=False)
    console.print(ui.build(state, Translator(lang), width, height))
    return console.file.getvalue()


class BuildSizes(unittest.TestCase):
    def test_widths_do_not_raise_and_show_sections(self):
        t = Translator("es")
        for width in (60, 80, 120, 200):
            with self.subTest(width=width):
                # 70 rows: Processes only appears when rows remain (height budget in build())
                out = render(fixture_state(), width, 70)
                for key in ("cpu", "gpu", "fans", "profile", "history", "system", "processes"):
                    self.assertIn(t(key), out)

    def test_every_theme_and_overlay(self):
        for theme in ui.THEMES:
            for overlay in ("help_visible", "events_visible"):
                state = fixture_state()
                state.update(theme=theme, **{overlay: True})
                render(state, 80)

    def test_small_terminal_message_only(self):
        t = Translator("es")
        for width, height in ((40, 40), (80, 10), (59, 20), (60, 19), (34, 3)):
            with self.subTest(size=(width, height)):
                out = render(fixture_state(), width, height)
                self.assertIn("Terminal muy pequeña", out)
                self.assertIn("60x20", out)
                self.assertNotIn(t("processes"), out)  # sin paneles
                self.assertNotIn("ROG MONITOR", out)
        ok = render(fixture_state(), 60, 20)
        self.assertNotIn("Terminal muy pequeña", ok)

    def test_cjk_process_names_do_not_raise(self):
        state = fixture_state()
        state["procs"][0]["name"] = "日本語のプロセス名とても長い名前" * 3
        state["procs"][1]["name"] = "한국어-프로세스"
        state["procs"][2]["name"] = "ñandú-😀-proc"
        for width in (60, 80, 120):
            lines = render(state, width).splitlines()
            self.assertTrue(lines)
            self.assertTrue(all(cell_len(line) <= width for line in lines))

    def test_render_time(self):
        state = fixture_state()
        t0 = time.perf_counter()
        for _ in range(10):
            render(state, 120)
        ms = (time.perf_counter() - t0) / 10 * 1000
        self.assertLess(ms, 250, f"build+print tardó {ms:.1f} ms")


class MissingEverything(unittest.TestCase):
    def state(self):
        state = fixture_state()
        state["gpu"] = {"mode": "Hybrid", "pending": None, "supported": [], "active": None}
        state["battery"] = None
        state["cpu_watts"] = None
        state["rapl_available"] = False
        state["fans"] = []
        state["fps"] = None
        state["asus_profile"] = state["ppd_profile"] = None
        state["cpu"].update(avg=None, max=None, min=None, package=None, freq_ghz=None,
                            hot90=None, throttle_count=None, epp=None, governor=None,
                            model=None)
        return state

    def test_na_with_reasons(self):
        t = Translator("es")
        # 120 columns: the CPU panel is 60 wide, so the long RAPL hint stays on one line
        out = render(self.state(), 120)
        self.assertNotIn("None", out)
        self.assertNotIn("null", out)
        for key in ("power_na_hint", "fans_none", "battery_none", "gpu_suspended",
                    "na_sensor", "na_unavail"):
            self.assertIn(t(key), out, key)
        self.assertIn("N/A (" + t("power_na_hint") + ")", out)

    def test_integrated_gpu_off_reason(self):
        state = self.state()
        state["gpu"]["mode"] = "Integrated"
        out = render(state, 160)
        self.assertIn(Translator("es")("gpu_off"), out)

    def test_missing_state_in_every_language(self):
        for lang in STRINGS:
            with self.subTest(lang=lang):
                out = render(self.state(), 160, lang=lang)
                self.assertNotIn("None", out)


class I18nKeys(unittest.TestCase):
    def test_all_languages_have_same_keys(self):
        base = set(STRINGS["es"])
        for lang, strings in STRINGS.items():
            self.assertEqual(base, set(strings), lang)

    def test_help_lists_exactly_bound_keys(self):
        for lang, strings in STRINGS.items():
            with self.subTest(lang=lang):
                listed = [line[0] for line in strings["help_body"].split("\n")
                          if line[:2].strip() and line[1:3] == "  "]
                self.assertEqual(sorted(listed), sorted(BOUND_KEYS))
                self.assertEqual(sorted(k for k, _ in strings["keys_pairs"]),
                                 sorted(BOUND_KEYS))


def lines_of(renderable, width) -> list[str]:
    console = Console(width=width, file=io.StringIO(), force_terminal=False)
    console.print(renderable)
    return console.file.getvalue().splitlines()


def event(level, message="boom", age_s=30.0, stamp="12:00:00", with_epoch=True):
    ctx = {"ts_epoch": time.time() - age_s} if with_epoch else {}
    return (stamp, level, message, "thermal", ctx)


class HeroStrip(unittest.TestCase):
    th = ui.THEMES["rog"]

    def hero(self, state, width=120, lang="es"):
        return "\n".join(lines_of(ui.hero_strip(state, Translator(lang), self.th, width), width))

    def test_values_from_fixture(self):
        out = self.hero(fixture_state())
        for expected in ("62°C", "pkg 69°C", "3%", "51°C", "2%", "0.1/8", "performance", "80%"):
            self.assertIn(expected, out)

    def test_cpu_tile_uses_the_header_temperature(self):
        state = fixture_state()
        state["cpu"].update(avg=88.4, package=95.0)
        self.assertIn("88°C", self.hero(state))
        self.assertIn(Translator("es")("state_hot"), render(state, 120, 70))

    def test_all_none_is_na_never_zero(self):
        state = MissingEverything().state()
        state["cpu"]["usage"] = None
        state["cpu"]["avg"] = None
        for width in (60, 120):
            out = self.hero(state, width)
            self.assertIn("N/A", out)
            for bad in ("None", "nan", "0%", "0°C"):
                self.assertNotIn(bad, out)

    def test_dgpu_suspended_and_off_show_their_text(self):
        state = fixture_state()
        state["gpu"] = {"mode": "Hybrid", "pending": None, "supported": [], "active": None}
        t = Translator("es")
        self.assertIn("dGPU suspendida", self.hero(state))
        self.assertIn(t("gpu_suspended"), self.hero(state, 300))
        state["gpu"]["mode"] = "Integrated"
        out = self.hero(state)
        self.assertIn("dGPU apagada", out)
        self.assertNotIn("N/A", out)

    def test_never_wider_than_the_terminal(self):
        for width in (60, 80, 99, 100, 120, 160, 200):
            for state in (fixture_state(), MissingEverything().state()):
                for line in lines_of(ui.hero_strip(state, Translator("es"), self.th, width), width):
                    self.assertLessEqual(cell_len(line), width, (width, line))

    def test_compact_grid_below_100_columns(self):
        lines = lines_of(ui.hero_strip(fixture_state(), Translator("es"), self.th, 80), 80)
        self.assertEqual(len(lines), 2)
        self.assertIn("VRAM", lines[1] + lines[0])
        self.assertNotIn("█", "".join(lines))
        big = lines_of(ui.hero_strip(fixture_state(), Translator("es"), self.th, 120), 120)
        self.assertGreaterEqual(len(big), 4)


class AlertBadge(unittest.TestCase):
    th = ui.THEMES["rog"]

    def badge(self, events, width=120, lang="es"):
        state = fixture_state()
        state["events"] = events
        return ui.alert_badge(state, Translator(lang), self.th, width)

    def test_recent_crit_shows_one_line(self):
        badge = self.badge([event("crit", "CPU caliente: 95°C", stamp="14:03:09")])
        self.assertIsNotNone(badge)
        self.assertNotIn("\n", badge.plain)
        for part in ("⚠", "1 aviso", "CPU caliente: 95°C", "14:03:09", "v"):
            self.assertIn(part, badge.plain)

    def test_none_for_old_or_info_events(self):
        self.assertIsNone(self.badge([]))
        self.assertIsNone(self.badge([event("crit", age_s=601)]))
        self.assertIsNone(self.badge([event("info")]))

    def test_plural_and_other_languages(self):
        two = [event("warn", "a"), event("crit", "b")]
        self.assertIn("2 avisos", self.badge(two).plain)
        self.assertIn("1 warning", self.badge(two[:1], lang="en").plain)
        self.assertIn("2 warnings", self.badge(two, lang="en").plain)
        for lang in STRINGS:
            self.assertIn("2", self.badge(two, lang=lang).plain)

    def test_clock_stamp_fallback_with_midnight_wrap(self):
        ev = event("warn", stamp="23:59:30", with_epoch=False)
        # 40 s after midnight the event is 40 s old; 30 min after it is 1830 s old
        just_after = time.mktime((2026, 1, 2, 0, 0, 10, 0, 0, -1))
        later = time.mktime((2026, 1, 2, 0, 30, 0, 0, 0, -1))
        self.assertEqual(ui._event_age(ev, just_after), 40)
        self.assertEqual(ui._event_age(ev, later), 1830)

    def test_future_dated_event_is_not_recent(self):
        state = fixture_state()
        state["events"] = [event("crit", "x")]
        state["events"][0][4]["ts_epoch"] = time.time() + 3600
        self.assertIsNone(ui.alert_badge(state, Translator("es"), self.th, 120))

    def test_message_is_truncated_but_the_v_hint_stays(self):
        badge = self.badge([event("crit", "x" * 300)], width=60)
        self.assertLessEqual(cell_len(badge.plain), 60)
        self.assertTrue(badge.plain.rstrip().endswith("v"))

    def test_main_screen_has_badge_and_no_events_panel(self):
        t = Translator("es")
        state = fixture_state()
        state["events"] = [event("crit", "CPU caliente: 95°C")]
        out = render(state, 120, 50)
        self.assertIn("CPU caliente: 95°C", out)
        self.assertNotIn(t("events"), out)
        self.assertNotIn(t("events_hint"), out)
        quiet = render(fixture_state(), 120, 50)
        self.assertNotIn(t("events"), quiet)
        self.assertNotIn("⚠", quiet)

    def test_full_view_still_lists_everything(self):
        state = fixture_state()
        state["events"] = [event("info", "uno"), event("crit", "dos")]
        state["events_visible"] = True
        out = render(state, 120, 40)
        self.assertIn(Translator("es")("events_all_title"), out)
        self.assertIn("uno", out)
        self.assertIn("dos", out)


class LayoutTiers(unittest.TestCase):
    def test_no_line_wider_than_the_terminal(self):
        for width, height in ((60, 24), (80, 30), (100, 40), (120, 40), (160, 45), (200, 50),
                              (120, 70), (60, 70)):
            for state in (fixture_state(), MissingEverything().state()):
                with self.subTest(size=(width, height)):
                    for line in render(state, width, height).splitlines():
                        self.assertLessEqual(cell_len(line), width, line)

    def test_column_tiers_by_width(self):
        t = Translator("es")

        def title_rows(width):
            lines = render(fixture_state(), width, 70).splitlines()
            rows = {}
            for key in ("cpu", "gpu", "fans", "profile"):
                title = f"  {t(key)}  "  # panel padding; hero tile titles read "  CPU °C  "
                hit = [(i, line.index(title)) for i, line in enumerate(lines) if title in line]
                self.assertTrue(hit, (width, key))
                rows[key] = hit[-1]  # the panel title; the hero tile above has one too
            return rows

        wide = title_rows(160)
        self.assertEqual(wide["cpu"][0], wide["gpu"][0])
        self.assertEqual(wide["cpu"][0], wide["fans"][0])  # three columns on one row
        self.assertLess(wide["cpu"][1], wide["gpu"][1])
        self.assertLess(wide["gpu"][1], wide["fans"][1])
        self.assertGreater(wide["profile"][0], wide["fans"][0])  # fans+profile stacked
        mid = title_rows(120)
        self.assertEqual(mid["cpu"][0], mid["gpu"][0])  # two columns
        self.assertNotEqual(mid["fans"][0], mid["cpu"][0])
        narrow = title_rows(80)
        rows = [narrow[k][0] for k in ("cpu", "gpu", "fans", "profile")]  # one column: stacked
        self.assertEqual(rows, sorted(set(rows)))

    def test_processes_only_when_rows_remain(self):
        t = Translator("es")
        self.assertNotIn(t("processes"), render(fixture_state(), 120, 30))
        self.assertIn(t("processes"), render(fixture_state(), 120, 45))
        self.assertIn(t("processes"), render(fixture_state(), 160, 55))

    def test_everything_above_processes_fits_at_gaming_sizes(self):
        t = Translator("es")
        for width, height in ((120, 40), (160, 45)):
            with self.subTest(size=(width, height)):
                out = render(fixture_state(), width, height)
                for key in ("cpu", "gpu", "fans", "profile", "history", "system"):
                    self.assertIn(t(key), out, key)
                self.assertIn("disk1", out)  # last SYSTEM row survives
                self.assertLessEqual(len(out.splitlines()), height)

    def test_system_survives_a_40_row_terminal_from_100_columns(self):
        for width in (100, 120, 140, 200):
            self.assertIn(Translator("es")("system"), render(fixture_state(), width, 40))

    def test_history_draws_only_cpu_and_gpu_temperature_and_usage(self):
        t = Translator("es")
        for width, height in ((80, 70), (120, 40), (160, 50), (200, 60)):
            with self.subTest(size=(width, height)):
                out = render(fixture_state(), width, height)
                for key in ("cpu_power_graph", "gpu_power_graph", "ram_usage_graph"):
                    self.assertNotIn(t(key), out)
        wide = render(fixture_state(), 160, 50)
        row = next(ln for ln in wide.splitlines() if "CPU °C  " in ln and "CPU %" in ln)
        for key in ("cpu_temp_graph", "cpu_usage_graph", "gpu_temp_graph", "gpu_util_graph"):
            self.assertIn(t(key), row)

    def test_keys_bar_is_one_line_when_it_fits(self):
        for width in (120, 160):
            self.assertEqual(len(lines_of(ui.keys_bar(Translator("es"), ui.THEMES["rog"], "",
                                                      width), width)), 1)
        self.assertIn("h", ui.keys_bar(Translator("es"), ui.THEMES["rog"], "", 120).plain)

    def test_hard_coded_spanish_moved_to_i18n(self):
        state = fixture_state()
        out = render(state, 160, 60, lang="en")
        self.assertIn("health", out)
        self.assertNotIn("salud", out)
        self.assertNotIn("ciclos", out)
        for lang, strings in STRINGS.items():
            for key in ("battery_health", "battery_cycles", "exiting", "state"):
                self.assertIn(key, strings, (lang, key))


if __name__ == "__main__":
    unittest.main()
