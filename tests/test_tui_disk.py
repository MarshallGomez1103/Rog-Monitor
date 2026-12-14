"""Disk space view in the TUI (key w): scan in the background, browse, by-type rows, panel."""

import io
import os
import tempfile
import time
import unittest
from unittest import mock

from rich.console import Console

from rog_monitor import app, tui_disk, ui
from rog_monitor.i18n import STRINGS, Translator
from rog_monitor.keys import ESC

try:
    from test_tui_render import fixture_state
except ImportError:  # pragma: no cover - run as a package
    from tests.test_tui_render import fixture_state

TH = {"accent": "cyan", "title": "bold", "key": "bold", "border": "white"}


def write(path, size):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(b"x" * size)


def wait(mode, seconds=10.0):
    end = time.monotonic() + seconds
    while mode.scanning and time.monotonic() < end:
        time.sleep(0.01)
    return mode.view()


def render(renderable, width=140, height=40):
    console = Console(file=io.StringIO(), width=width, height=height, color_system=None)
    console.print(renderable)
    return console.file.getvalue()


class Tree(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = self.tmp.name
        write(os.path.join(root, "videos", "a.mp4"), 400_000)
        write(os.path.join(root, "videos", "deep", "b.mkv"), 200_000)
        write(os.path.join(root, "docs", "c.pdf"), 50_000)
        write(os.path.join(root, "loose.txt"), 10_000)
        self.root = root

    def tearDown(self):
        self.tmp.cleanup()

    def mode(self):
        m = tui_disk.DiskMode()
        m.open(self.root)
        return m

    def test_scan_runs_in_the_background_and_lists_the_biggest_first(self):
        m = self.mode()
        view = wait(m)
        self.assertTrue(view["ready"])
        self.assertIsNone(view["error"])
        names = [r.get("name") for r in view["rows"]]
        self.assertEqual(names[0], "videos")
        self.assertIn("docs", names)
        self.assertIn("loose.txt", names)
        self.assertGreater(view["total"], 600_000)
        self.assertEqual(view["path"], os.path.realpath(self.root))

    def test_open_a_folder_and_go_back_up(self):
        m = self.mode()
        wait(m)
        m.handle(tui_disk.ENTER)          # videos
        view = m.view()
        self.assertEqual(view["depth"], 1)
        self.assertTrue(view["path"].endswith(os.sep + "videos"))
        self.assertEqual(view["rows"][0]["name"], "a.mp4")
        m.handle("b")
        view = m.view()
        self.assertEqual(view["depth"], 0)
        self.assertEqual(view["rows"][view["selected"]]["name"], "videos")

    def test_letter_keys_move_like_the_arrows(self):
        m = self.mode()
        wait(m)
        m.handle("j")
        self.assertEqual(m.view()["selected"], 1)
        m.handle(tui_disk.UP)
        self.assertEqual(m.view()["selected"], 0)
        m.handle("k")                      # stays at the top
        self.assertEqual(m.view()["selected"], 0)
        for _ in range(20):
            m.handle(tui_disk.DOWN)        # stops at the last row
        self.assertEqual(m.view()["selected"], len(m.view()["rows"]) - 1)

    def test_a_file_does_not_open(self):
        m = self.mode()
        view = wait(m)
        idx = [r.get("name") for r in view["rows"]].index("loose.txt")
        for _ in range(idx):
            m.handle("j")
        m.handle("o")
        self.assertEqual(m.view()["depth"], 0)

    def test_by_type_groups_extensions(self):
        m = self.mode()
        wait(m)
        m.handle("y")
        view = m.view()
        self.assertTrue(view["by_type"])
        cats = [r["cat"] for r in view["rows"]]
        self.assertEqual(cats[0], "video")
        self.assertIn("document", cats)
        self.assertIn("mkv", view["rows"][0]["exts"])

    def test_escape_and_w_close_and_r_scans_again(self):
        m = self.mode()
        wait(m)
        m.handle("r")
        view = wait(m)
        self.assertTrue(view["ready"])
        m.handle(ESC)
        self.assertFalse(m.is_open)
        m.open()
        self.assertTrue(m.view()["ready"])  # the last result is kept, no new scan
        m.handle("w")
        self.assertFalse(m.is_open)

    def test_missing_folder_reports_an_error(self):
        m = tui_disk.DiskMode()
        m.open(os.path.join(self.root, "nope"))
        view = wait(m)
        self.assertEqual(view["error"], "missing")
        text = render(tui_disk.disk_panel(view, Translator("en"), TH, 120, 30))
        self.assertIn("The folder does not exist.", text)

    def test_shutdown_cancels_a_scan(self):
        seen = {}

        class Slow:
            def __init__(self, root, cancel, progress, max_seconds):
                seen["cancel"] = cancel

            def scan(self):
                end = time.monotonic() + 5
                while not seen["cancel"]() and time.monotonic() < end:
                    time.sleep(0.01)
                raise tui_disk.disk_usage.ScanError("unreadable")

        m = tui_disk.DiskMode(scanner_factory=lambda root, **kw: Slow(root, **kw))
        m.open(self.root)
        self.assertTrue(m.view()["scanning"])
        m.shutdown()
        start = time.monotonic()
        wait(m, 3)
        self.assertLess(time.monotonic() - start, 3)
        self.assertFalse(m.is_open)


class Panel(unittest.TestCase):
    def test_panel_shows_bars_shares_and_the_owner_legend(self):
        view = {"scanning": False, "progress": {}, "error": None, "by_type": False, "path": "/home/me",
                "depth": 0, "total": 2048, "mine": 1024, "partial": True, "stop_reason": "time",
                "parent_size": 2048, "ready": True, "selected": 0,
                "rows": [{"name": "Videos", "kind": "dir", "size": 1536, "mine": 1536, "children": [{}]},
                         {"name": "x.bin", "kind": "file", "size": 512, "mine": 0},
                         {"name": "", "kind": "other", "size": 0, "count": 7, "mine": 0}]}
        text = render(tui_disk.disk_panel(view, Translator("es"), TH, 120, 30))
        self.assertIn("ESPACIO EN DISCO", text)
        self.assertIn("75.0%", text)
        self.assertIn("1.5 KB", text)
        self.assertIn("Videos" + os.sep, text)
        self.assertIn("7 elementos más pequeños", text)
        self.assertIn("tuyo", text)
        self.assertIn("del sistema", text)
        self.assertIn("análisis incompleto", text)
        self.assertIn("█", text)
        self.assertIn("▒", text)

    def test_progress_while_scanning(self):
        view = {"scanning": True, "progress": {"entries": 1234, "bytes": 5 * 1024 ** 3, "elapsed_s": 3.2,
                                               "current": "/home/me/Music"},
                "error": None, "by_type": False, "path": "/home/me", "depth": 0, "total": 0, "mine": 0,
                "partial": False, "stop_reason": None, "parent_size": 0, "ready": False, "selected": 0,
                "rows": []}
        text = render(tui_disk.disk_panel(view, Translator("en"), TH, 120, 30))
        self.assertIn("Scanning… 1,234 items · 5.0 GB · 3 s", text)
        self.assertIn("/home/me/Music", text)

    def test_human_size(self):
        self.assertEqual(tui_disk.human_size(0), "0 B")
        self.assertEqual(tui_disk.human_size(1023), "1023 B")
        self.assertEqual(tui_disk.human_size(1024), "1.0 KB")
        self.assertEqual(tui_disk.human_size(3 * 1024 ** 4), "3.0 TB")

    def test_category_matches_the_desktop_view(self):
        self.assertEqual(tui_disk.category_of("MP4"), "video")
        self.assertEqual(tui_disk.category_of("gguf"), "code")
        self.assertEqual(tui_disk.category_of("weird"), "other")


class Labels(unittest.TestCase):
    def test_every_label_has_eight_languages(self):
        for key, values in tui_disk.LABELS.items():
            self.assertEqual(set(values), set(tui_disk.LANGS), key)
            for lang in tui_disk.LANGS:
                self.assertEqual(STRINGS[lang][key], values[lang])

    def test_help_and_key_bar_list_w(self):
        for lang in tui_disk.LANGS:
            self.assertIn(["w", STRINGS[lang]["dk.key"]], STRINGS[lang]["keys_pairs"])
            self.assertIn("\nw  ", STRINGS[lang]["help_body"])


class AppKeys(unittest.TestCase):
    def make(self):
        a = object.__new__(app.App)
        a.t = Translator("en")
        a.update_offer = None
        a.settings = None
        a.disk = mock.Mock(is_open=False)
        a.help_visible = a.events_visible = True
        a.detail_view = "cpu"
        return a

    def test_w_opens_the_view_and_hides_other_screens(self):
        a = self.make()
        self.assertTrue(a.handle_key("w", {}))
        a.disk.open.assert_called_once_with()
        self.assertFalse(a.help_visible or a.events_visible)
        self.assertIsNone(a.detail_view)

    def test_keys_go_to_the_view_while_it_is_open(self):
        a = self.make()
        a.disk.is_open = True
        self.assertTrue(a.handle_key("p", {}))   # not a profile change
        a.disk.handle.assert_called_once_with("p")
        self.assertFalse(a.handle_key("q", {}))  # q still quits

    def test_w_is_a_bound_key(self):
        self.assertIn("w", app.BOUND_KEYS)

    def test_screen_draws_the_disk_panel(self):
        state = fixture_state()
        state["disk_view"] = {"scanning": False, "progress": {}, "error": None, "by_type": True,
                              "path": "/", "depth": 0, "total": 100, "mine": 0, "partial": False,
                              "stop_reason": None, "parent_size": 100, "ready": True, "selected": 0,
                              "rows": [{"cat": "video", "size": 100, "count": 1, "exts": ["mp4"]}]}
        text = render(ui.build(state, Translator("en"), 140, 40))
        self.assertIn("DISK SPACE", text)
        self.assertIn("By file type", text)
        self.assertIn("Video", text)
        self.assertIn(".mp4", text)


if __name__ == "__main__":
    unittest.main()
