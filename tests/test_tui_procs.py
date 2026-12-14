"""TUI process view (key o), the top-processes line, mouse clicks and the window title."""

import io
import os
import tempfile
import unittest
from unittest import mock

from rich.console import Console

from rog_monitor import app, procs, tui_procs, ui
from rog_monitor.i18n import STRINGS, Translator
from rog_monitor.keys import DOWN, ENTER, ESC, UP

try:
    from test_tui_render import fixture_state
except ImportError:  # pragma: no cover - run as a package
    from tests.test_tui_render import fixture_state

TH = {"accent": "cyan", "title": "bold", "key": "bold", "border": "white", "bar": "cyan"}


def rows(n=30):
    return [{"pid": 100 + i, "name": f"p{i}", "cpu": float(i % 7), "mem_mb": (i * 37) % 500}
            for i in range(n)]


def render(renderable, width, height=None):
    console = Console(width=width, height=height, file=io.StringIO(), force_terminal=False)
    console.print(renderable)
    return console.file.getvalue()


class ProcViewTests(unittest.TestCase):
    def setUp(self):
        self.view = tui_procs.ProcView()
        self.view.open()
        self.view.page = 10
        self.view.set_rows(rows())

    def test_sorted_by_cpu_then_by_ram(self):
        cpus = [r["cpu"] for r in self.view.view()["rows"]]
        self.assertEqual(cpus, sorted(cpus, reverse=True))
        self.view.handle("s")
        mems = [r["mem_mb"] for r in self.view.view()["rows"]]
        self.assertEqual(self.view.sort, "mem")
        self.assertEqual(mems, sorted(mems, reverse=True))

    def test_selection_follows_the_process_across_samples_and_sorts(self):
        self.view.move(3)
        pid = self.view.selected_pid
        self.view.set_sort("mem")
        self.assertEqual(self.view.selected_pid, pid)
        changed = rows()
        for row in changed:
            row["cpu"] = 100.0 - row["pid"] / 10
        self.view.set_rows(changed)
        self.assertEqual(self.view.selected_pid, pid)

    def test_keys_move_page_and_scroll(self):
        self.view.handle(DOWN)
        self.view.handle("j")
        self.assertEqual(self.view.index, 2)
        self.view.handle(UP)
        self.assertEqual(self.view.index, 1)
        self.view.handle("]")
        self.assertEqual(self.view.index, 11)
        self.assertEqual(self.view.top, 2)  # the selection stays on screen
        self.view.move(1000)
        self.assertEqual(self.view.index, 29)
        self.assertEqual(self.view.top, 20)
        self.view.handle("[")
        self.assertEqual(self.view.index, 19)

    def test_enter_and_a_second_click_open_the_detail(self):
        self.view.handle(ENTER)
        self.assertTrue(self.view.show_detail)
        self.view.handle(ENTER)
        self.view.select(4)
        self.assertEqual(self.view.index, 4)
        self.assertFalse(self.view.show_detail)
        self.view.select(4)
        self.assertTrue(self.view.show_detail)
        self.view.select(99)  # outside the list: nothing changes
        self.assertEqual(self.view.index, 4)

    def test_detail_without_reader_or_when_the_process_ended(self):
        self.view.show_detail = True
        self.assertEqual(self.view.view()["detail"], {"pid": self.view.selected_pid, "gone": False})
        gone = tui_procs.ProcView(detail_reader=lambda pid: None)
        gone.open()
        gone.set_rows(rows(3))
        gone.show_detail = True
        self.assertTrue(gone.view()["detail"]["gone"])

    def test_command_lines_are_read_once_and_only_for_rows_on_screen(self):
        calls = []
        view = tui_procs.ProcView(cmd_reader=lambda pid: calls.append(pid) or f"/bin/p {pid}")
        view.open()
        view.page = 5
        view.set_rows(rows())
        first = view.view()
        view.view()
        self.assertEqual(len(calls), 5)
        self.assertEqual(sorted(first["cmds"]), sorted(r["pid"] for r in first["rows"][:5]))

    def test_esc_and_o_close(self):
        self.view.handle(ESC)
        self.assertFalse(self.view.is_open)
        self.view.open()
        self.view.handle("o")
        self.assertFalse(self.view.is_open)

    def test_merge_rows_for_readers_without_a_table(self):
        merged = tui_procs.merge_rows([{"pid": 1, "name": "a", "cpu": 5.0, "mem_mb": 10}],
                                      [{"pid": 1, "name": "a", "mem_mb": 10},
                                       {"pid": 2, "name": "b", "mem_mb": 900}])
        self.assertEqual(sorted(r["pid"] for r in merged), [1, 2])
        self.assertEqual(next(r for r in merged if r["pid"] == 2)["cpu"], 0.0)


class ProcFsTests(unittest.TestCase):
    def test_detail_reads_proc(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "42"))
            with open(os.path.join(root, "stat"), "w") as fh:
                fh.write("cpu  1 2 3 4\nbtime 1000\n")
            fields = ["S"] + ["0"] * 18 + [str(100 * 50)]  # starttime = 50 s after boot
            with open(os.path.join(root, "42", "stat"), "w") as fh:
                fh.write("42 (my (odd) app) " + " ".join(fields) + "\n")
            with open(os.path.join(root, "42", "status"), "w") as fh:
                fh.write("Name:\tmy app\nState:\tS (sleeping)\nPPid:\t7\nUid:\t0\t0\t0\t0\n"
                         "Threads:\t12\nVmRSS:\t204800 kB\nVmSwap:\t0 kB\n")
            with open(os.path.join(root, "42", "cmdline"), "wb") as fh:
                fh.write(b"/usr/bin/app\0--flag\0")
            with mock.patch.object(procs, "_clk_tck", return_value=100):
                info = procs.detail(42, root=root, now=1000 + 50 + 7200)
        self.assertEqual(info["cmd"], "/usr/bin/app --flag")
        self.assertEqual(info["state"], "S (sleeping)")
        self.assertEqual((info["threads"], info["ppid"], info["rss_mb"]), (12, 7, 200))
        self.assertEqual(info["started_s_ago"], 7200)
        self.assertIsNotNone(info["user"])

    def test_detail_of_a_missing_process(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertIsNone(procs.detail(42, root=root))
            self.assertEqual(procs.cmdline(42, root=root), "")

    @unittest.skipUnless(os.path.isdir("/proc/self"), "needs /proc")
    def test_table_has_every_process_idle_ones_too(self):
        reader = procs.ProcReader()
        reader.read()
        reader.read()
        table = reader.table()
        self.assertIn(os.getpid(), {r["pid"] for r in table})
        self.assertGreaterEqual(len(table), len(reader._last_rows))
        self.assertTrue({"pid", "name", "cpu", "mem_mb"} <= set(table[0]))


class DrawingTests(unittest.TestCase):
    def state(self, **extra):
        state = fixture_state()
        state.update(extra)
        return state

    def test_process_screen_rows_sort_header_and_hits(self):
        view = tui_procs.ProcView()
        view.open()
        view.set_rows(rows())
        state = self.state(procs_view=view.view())
        text = render(ui.build(state, Translator("en"), 120, 30), 120, 30)
        self.assertIn("PROCESSES", text)
        self.assertIn("CPU % ▼", text)
        self.assertIn("p6 ", text)
        self.assertIn("of 30", text)
        page = state["procs_view"]["page"]
        self.assertGreater(page, 10)
        sorts = {a: (x0, x1) for x0, y0, x1, y1, a in ui.HITS if a.startswith("sort:")}
        self.assertEqual(set(sorts), {"sort:cpu", "sort:mem"})
        self.assertLess(sorts["sort:cpu"][1], sorts["sort:mem"][0])
        row_hits = [a for *_, a in ui.HITS if a.startswith("row:")]
        self.assertEqual(len(row_hits), page)

    def test_detail_pane_and_translations(self):
        detail = {"pid": 7, "cmd": "/usr/bin/game --fast", "name": "game", "user": "me",
                  "state": "R (running)", "threads": 3, "ppid": 1, "rss_mb": 900, "swap_mb": 0,
                  "started_s_ago": 7300}
        view = tui_procs.ProcView(detail_reader=lambda pid: detail)
        view.open()
        view.set_rows(rows(5))
        view.show_detail = True
        for lang in STRINGS:
            text = render(ui.build(self.state(procs_view=view.view()), Translator(lang), 120, 30),
                          120, 30)
            self.assertIn("/usr/bin/game --fast", text, lang)
            self.assertIn("900 MB", text, lang)

    def test_top_processes_line_when_the_panel_has_no_room(self):
        state = self.state(procs=[{"pid": 1, "name": "firefox", "cpu": 12.5, "mem_mb": 900},
                                  {"pid": 2, "name": "steam", "cpu": 4.0, "mem_mb": 300}])
        short = render(ui.build(state, Translator("es"), 160, 36), 160, 36)
        self.assertIn("Más CPU", short)
        self.assertIn("firefox 12.5%", short)
        self.assertNotIn("PROCESOS", short)
        tall = render(ui.build(state, Translator("es"), 160, 60), 160, 60)
        self.assertIn("PROCESOS", tall)
        self.assertNotIn("Más CPU", tall)
        hidden = render(ui.build(dict(state, panels_hidden=["procs"]), Translator("es"), 160, 36),
                        160, 36)
        self.assertNotIn("Más CPU", hidden)

    def test_main_screen_hits_panels_and_keys(self):
        for width in (160, 120, 80):
            with self.subTest(width=width):
                ui.build(self.state(), Translator("en"), width, 60)
                actions = {a for *_, a in ui.HITS}
                self.assertTrue({"key:i", "key:u", "key:c", "key:w"} <= actions, actions)
        ui.build(self.state(), Translator("en"), 160, 60)
        keys = [(x0, x1, a) for x0, y0, x1, y1, a in ui.HITS if y0 == 1]
        self.assertIn("key:q", [a for *_, a in keys])
        self.assertIn("key:o", [a for *_, a in keys])
        # the CPU panel sits left of the GPU panel in the three-column layout
        cpu = next(h for h in ui.HITS if h[4] == "key:i" and h[1] > 1)
        gpu = next(h for h in ui.HITS if h[4] == "key:u" and h[1] > 1)
        self.assertLess(cpu[0], gpu[0])


class AppMouseTests(unittest.TestCase):
    def app(self):
        a = app.App.__new__(app.App)
        a.procview = tui_procs.ProcView()
        a.detail_view = None
        a.pressed = []
        a.handle_key = lambda key, state: a.pressed.append(key) or True
        return a

    def test_click_on_a_hit_presses_its_key(self):
        a = self.app()
        with mock.patch.object(ui, "HITS", [(0, 0, 10, 5, "key:i"), (10, 0, 20, 5, "key:q")]):
            self.assertTrue(app.App.handle_mouse(a, "MOUSE:click:3:2", {}))
            app.App.handle_mouse(a, "MOUSE:click:15:2", {})
            app.App.handle_mouse(a, "MOUSE:click:50:50", {})  # nowhere
        self.assertEqual(a.pressed, ["i", "q"])

    def test_wheel_and_right_click(self):
        a = self.app()
        app.App.handle_mouse(a, "MOUSE:down:0:0", {})
        app.App.handle_mouse(a, "MOUSE:right:0:0", {})
        a.detail_view = "cpu"
        app.App.handle_mouse(a, "MOUSE:up:0:0", {})
        self.assertEqual(a.pressed, [DOWN, ESC, "["])

    def test_process_view_rows_sort_and_wheel(self):
        a = self.app()
        a.procview.open()
        a.procview.set_rows(rows())
        hits = [(100, 3, 116, 4, "sort:mem"), (1, 5, 119, 6, "row:2")]
        with mock.patch.object(ui, "HITS", hits):
            app.App.handle_mouse(a, "MOUSE:click:105:3", {})
            self.assertEqual(a.procview.sort, "mem")
            app.App.handle_mouse(a, "MOUSE:click:50:5", {})
            self.assertEqual(a.procview.index, 2)
        app.App.handle_mouse(a, "MOUSE:down:0:0", {})
        self.assertEqual(a.procview.index, 2 + tui_procs.WHEEL_STEP)
        self.assertEqual(a.pressed, [])


class TitleTests(unittest.TestCase):
    def test_title_is_pushed_set_and_popped(self):
        console = mock.Mock(is_terminal=True)
        out = io.StringIO()
        out.isatty = lambda: True
        with mock.patch.object(app.sys, "stdout", out), \
                mock.patch.object(app, "IS_WINDOWS", False), mock.patch.object(app, "IS_MAC", True):
            restore = app.name_terminal(console)
            console.set_window_title.assert_called_once_with("Rog-Monitor")
            restore()
        self.assertEqual(out.getvalue(), "\x1b[22;0t\x1b[23;0t")

    def test_no_terminal_no_escape_codes(self):
        console = mock.Mock(is_terminal=False)
        out = io.StringIO()
        with mock.patch.object(app.sys, "stdout", out), \
                mock.patch.object(app, "IS_WINDOWS", False), mock.patch.object(app, "IS_MAC", True):
            app.name_terminal(console)()
        console.set_window_title.assert_not_called()
        self.assertEqual(out.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
