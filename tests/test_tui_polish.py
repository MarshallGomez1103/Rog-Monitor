"""TUI polish: GPU name in the panel border, battery state in the top strip, one grid for
the System panel, the settings key in the key bar, at 80/120/160/200 columns."""

import copy
import io
import unittest

from rich.cells import cell_len
from rich.console import Console

from rog_monitor import tui_settings, ui
from rog_monitor.i18n import STRINGS, Translator

try:
    from test_tui_render import fixture_state, render
except ImportError:  # unittest from the repository root
    from tests.test_tui_render import fixture_state, render

WIDTHS = ((80, 70), (120, 40), (160, 50), (200, 60))
GPU_NAME = "NVIDIA GeForce RTX 4060 Laptop GPU"
LONG_GPU = "NVIDIA GeForce RTX 4090 Laptop GPU with a Very Long Marketing Name Indeed"


def draw(renderable, width=160) -> str:
    console = Console(width=width, file=io.StringIO(), force_terminal=False)
    console.print(renderable)
    return console.file.getvalue()


def state_with(**over) -> dict:
    st = fixture_state()
    for key, value in over.items():
        if isinstance(value, dict) and isinstance(st.get(key), dict):
            st[key] = {**st[key], **value}
        else:
            st[key] = value
    return st


def bottom_border(panel_text: str) -> str:
    return panel_text.rstrip("\n").splitlines()[-1]


class GpuNameInBorder(unittest.TestCase):
    def test_name_sits_in_the_bottom_border_like_the_cpu(self):
        t, th = Translator("es"), ui.THEMES["rog"]
        st = fixture_state()
        for width in (40, 60, 80):
            with self.subTest(width=width):
                gpu = draw(ui.gpu_panel(st, t, th, width), width)
                cpu = draw(ui.cpu_panel(st, t, th, width), width)
                self.assertIn(GPU_NAME if width >= 50 else "NVIDIA", bottom_border(gpu))
                self.assertIn("13th Gen", bottom_border(cpu))
                self.assertNotIn(t("model"), gpu)  # the "Model" row is gone

    def test_same_truncation_rule_as_the_cpu_name(self):
        t, th = Translator("en"), ui.THEMES["rog"]
        st = state_with(cpu={"model": LONG_GPU.replace("NVIDIA GeForce", "AMD Ryzen")})
        st["gpu"]["active"] = {**st["gpu"]["active"], "name": LONG_GPU}
        for width in (40, 60):
            with self.subTest(width=width):
                gpu = bottom_border(draw(ui.gpu_panel(st, t, th, width), width))
                cpu = bottom_border(draw(ui.cpu_panel(st, t, th, width), width))
                self.assertIn("…", gpu)
                self.assertEqual(cell_len(gpu), width)
                # both names are cut to the same number of cells
                self.assertEqual(gpu.index("…") - gpu.index("NVIDIA"), cpu.index("…") - cpu.index("AMD"))

    def test_sleeping_dgpu_keeps_its_last_name_and_unknown_has_no_border_name(self):
        t, th = Translator("en"), ui.THEMES["rog"]
        st = fixture_state()
        st["gpu"]["active"] = None
        st["gpu"]["name"] = GPU_NAME
        self.assertIn(GPU_NAME, bottom_border(draw(ui.gpu_panel(st, t, th, 80), 80)))
        st["gpu"].pop("name")
        self.assertNotIn("N/A", bottom_border(draw(ui.gpu_panel(st, t, th, 80), 80)))

    def test_names_use_the_theme_accent_and_unknown_stays_dim(self):
        t = Translator("en")
        st = fixture_state()
        for theme in ui.THEMES:
            th = ui.THEMES[theme]
            with self.subTest(theme=theme):
                self.assertEqual(ui.cpu_panel(st, t, th, 80).subtitle.style, th["accent"])
                self.assertEqual(ui.gpu_panel(st, t, th, 80).subtitle.style, th["accent"])
                self.assertEqual(ui._border_name(None, th, 80).style, th["dim"])

    def test_full_screen_at_every_width(self):
        for width, height in WIDTHS:
            with self.subTest(width=width):
                out = render(fixture_state(), width, height)
                border = next(ln for ln in out.splitlines() if GPU_NAME in ln)
                self.assertTrue(border.strip().endswith(("╯", "╯│")), border)


class BatteryInTopStrip(unittest.TestCase):
    STATUSES = {"Charging": "bat.charging", "Discharging": "bat.discharging",
                "Full": "bat.full", "Not charging": "bat.not_charging"}

    def test_every_status_and_language(self):
        for lang in STRINGS:
            t = Translator(lang)
            for status, key in self.STATUSES.items():
                with self.subTest(lang=lang, status=status):
                    st = state_with(battery={"capacity": 64, "status": status,
                                             "on_ac": status != "Discharging"})
                    text = ui.battery_status(st, t)
                    self.assertIn("64%", text)
                    self.assertIn(t(key), text)

    def test_strip_keeps_the_profile_and_shows_the_state_at_every_width(self):
        t = Translator("es")
        st = state_with(battery={"status": "Discharging", "on_ac": False, "capacity": 57})
        for width, height in WIDTHS:
            with self.subTest(width=width):
                top = "\n".join(render(st, width, height).splitlines()[:7])
                self.assertIn("57%", top)
                self.assertIn(t("bat.discharging"), top)
                self.assertTrue("performance" in top or "perf" in top)

    def test_narrow_cells_drop_the_icon_then_cut(self):
        st = state_with(battery={"status": "Not charging", "on_ac": True, "capacity": 80})
        t = Translator("en")
        self.assertEqual(ui.battery_status(st, t), "⚡ 80% · not charging")
        self.assertEqual(ui.battery_status(st, t, 16), "80% not charging")
        self.assertLessEqual(cell_len(ui.battery_status(st, t, 8)), 8)

    def test_without_battery_or_status(self):
        t = Translator("en")
        self.assertEqual(ui.battery_status(state_with(battery=None), t), "N/A · no battery")
        self.assertEqual(ui.battery_status(state_with(battery={"capacity": 90, "status": None,
                                                               "on_ac": None}), t), "90%")

    def test_profile_panel_translates_the_status_too(self):
        out = draw(ui.profile_panel(fixture_state(), Translator("es"), ui.THEMES["rog"]))
        self.assertIn("sin cargar", out)
        self.assertNotIn("Not charging", out)


class SystemGrid(unittest.TestCase):
    def lines(self, st, width=160, lang="en"):
        t = Translator(lang)
        out = draw(ui.system_panel(st, t, ui.THEMES["rog"], smart=True), width)
        return [ln for ln in out.splitlines() if "█" in ln or "░" in ln]

    def test_ram_and_disks_share_label_bar_and_number_columns(self):
        for width in (80, 120, 160, 200):
            with self.subTest(width=width):
                rows = self.lines(fixture_state(), width)
                self.assertEqual(len(rows), 3)  # RAM + two disks, one row each
                starts = {ln.index("█") if "█" in ln else ln.index("░") for ln in rows}
                self.assertEqual(len(starts), 1)
                bars = {ln.count("█") + ln.count("░") for ln in rows}
                self.assertEqual(bars, {ui.SYS_BAR_W})
                pct_ends = {ln.index("%") for ln in rows}
                self.assertEqual(len(pct_ends), 1)  # used/total and % right-aligned

    def test_every_disk_shows_io_temp_and_smart_in_the_same_columns(self):
        st = fixture_state()
        st["sys"]["disks"][1].update(read_mbps=12.3, write_mbps=0.0, temp=None)
        rows = self.lines(st)[1:]
        self.assertTrue(all("MB/s" in ln for ln in rows))
        self.assertIn("↓12.3 ↑0.0 MB/s", rows[1])
        self.assertIn("—", rows[1])  # no sensor: a dash in the temperature column
        self.assertEqual(len({ln.index("MB/s") for ln in rows}), 1)
        self.assertEqual(len({ln.index("SMART") for ln in rows}), 1)

    def test_long_disk_labels_are_cut_not_misaligned(self):
        st = fixture_state()
        st["sys"]["disks"][0]["label"] = "a-very-long-mount-name"
        rows = self.lines(st)
        self.assertEqual(len({ln.index("█") if "█" in ln else ln.index("░") for ln in rows}), 1)

    def test_no_disks_and_no_ram(self):
        st = fixture_state()
        st["sys"].update(disks=[], ram_total_gb=None, ram_used_gb=None, ram_percent=None)
        out = draw(ui.system_panel(st, Translator("es"), ui.THEMES["rog"]))
        self.assertIn("N/A", out)


class SettingsKey(unittest.TestCase):
    def test_c_is_in_the_key_bar_and_the_help_in_every_language(self):
        for lang in STRINGS:
            t = Translator(lang)
            with self.subTest(lang=lang):
                self.assertIn(["c", t("set.key")], t("keys_pairs"))
                self.assertIn("\nc  " + t("set.help"), t("help_body"))
        for width, height in WIDTHS:
            out = render(fixture_state(), width, height)
            self.assertIn(" c ", out.splitlines()[1] + " ")

    def test_paths_are_shown_with_a_tilde(self):
        import os
        home = os.path.expanduser("~")
        self.assertEqual(tui_settings.tilde(home + "/.config/x.json"), "~/.config/x.json")
        self.assertEqual(tui_settings.tilde("/etc/x"), "/etc/x")
        self.assertEqual(tui_settings.tilde(home + "x/y"), home + "x/y")


class NoSensors(unittest.TestCase):
    def test_everything_unknown_at_every_width(self):
        st = fixture_state()
        st["battery"] = None
        st["gpu"] = {"mode": None, "supported": [], "active": None}
        st["cpu"] = {k: None for k in st["cpu"]}
        st["sys"] = {k: (None if not isinstance(v, list) else []) for k, v in st["sys"].items()}
        for width, height in WIDTHS + ((60, 20),):
            with self.subTest(width=width):
                out = render(copy.deepcopy(st), width, height)
                self.assertTrue(all(cell_len(ln) <= width for ln in out.splitlines()))
                self.assertIn("N/A", out)


if __name__ == "__main__":
    unittest.main()
