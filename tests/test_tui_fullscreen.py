"""TUI detail screens use the whole terminal, leave with Esc/Space/right click, and the process
view can end a process after a y/n confirmation."""

import io
import math
import os
import signal
import unittest
from unittest import mock

from rich.console import Console

from rog_monitor import app, history_view, tui_procs, ui
from rog_monitor.history_store import METRICS, UNITS
from rog_monitor.i18n import STRINGS, Translator


def _summary():
    metrics = {}
    for k, m in enumerate(METRICS):
        sp = [50 + 20 * math.sin(i / 15 + k) for i in range(240)]
        metrics[m] = {"min": min(sp), "avg": sum(sp) / len(sp), "max": max(sp), "spark": sp,
                      "unit": UNITS[m]}
    return {"ok": True, "rows": 1440, "metrics": metrics, "enabled": True}


def _render(panel, width, height):
    con = Console(width=width, height=height, record=True, file=io.StringIO(), color_system=None)
    con.print(panel)
    return con.export_text().rstrip("\n").split("\n")


class HistoryFullScreen(unittest.TestCase):
    th = ui.THEMES["rog"]

    def test_fills_the_height_it_is_given(self):
        t = Translator("en")
        for width, height in ((160, 46), (100, 38), (80, 30)):
            lines = _render(ui.long_history_panel({"long_history": _summary()}, t, self.th, width, height),
                            width, height)
            self.assertEqual(len(lines), height, (width, height))
            self.assertIn("█", "".join(lines))

    def test_small_terminal_falls_back_to_the_table(self):
        t = Translator("en")
        lines = _render(ui.long_history_panel({"long_history": _summary()}, t, self.th, 80, 12), 80, 12)
        self.assertLessEqual(len(lines), 12)

    def test_says_how_to_go_back(self):
        t = Translator("es")
        text = "\n".join(_render(ui.long_history_panel({"long_history": _summary()}, t, self.th, 160, 40), 160, 40))
        self.assertIn("espacio", text)

    def test_fit_stretches_and_squeezes(self):
        self.assertEqual(history_view.fit([1, 2], 4), [1, 1, 2, 2])
        self.assertEqual(history_view.fit([1, 3, 5, 7], 2), [2, 6])
        self.assertEqual(history_view.fit([None, None, 4, 4], 2), [None, 4])
        self.assertEqual(history_view.fit([], 5), [])

    def test_scale_keeps_percent_and_never_empty(self):
        self.assertEqual(history_view.scale(10, 20, "%"), (0.0, 100.0))
        lo, hi = history_view.scale(40, 40, "°C")
        self.assertLess(lo, hi)

    def test_back_hint_in_every_language(self):
        self.assertEqual(len(STRINGS["back_hint"] if "back_hint" in STRINGS else
                             {k: 1 for k in history_view.LABELS["back_hint"]}), 8)


class SpaceLeaves(unittest.TestCase):
    def _app(self):
        a = object.__new__(app.App)
        a.t = Translator("en")
        a.help_visible = a.events_visible = False
        a.detail_view = "history"
        a.detail_page = 0
        return a

    def test_space_closes_a_detail_screen_and_help(self):
        a = self._app()
        self.assertTrue(a.handle_key(" ", {}))
        self.assertIsNone(a.detail_view)
        a.help_visible = True
        a.handle_key(" ", {})
        self.assertFalse(a.help_visible)

    def test_right_click_goes_back(self):
        a = self._app()
        a.handle_mouse("MOUSE:right:3:3", {})
        self.assertIsNone(a.detail_view)


class KillProcess(unittest.TestCase):
    def _view(self, result="ok"):
        calls = []

        def killer(pid, force):
            calls.append((pid, force))
            return result

        v = tui_procs.ProcView(killer=killer)
        v.open()
        v.set_rows([{"pid": 100 + i, "name": f"p{i}", "cpu": 10 - i, "mem_mb": 5} for i in range(5)])
        v.move(1)
        return v, calls

    def test_t_asks_and_y_sends_sigterm(self):
        v, calls = self._view()
        v.handle("t")
        self.assertEqual(v.view()["confirm"], {"pid": 101, "name": "p1", "force": False})
        self.assertEqual(calls, [])
        v.handle("y")
        self.assertEqual(calls, [(101, False)])
        self.assertEqual(v.view()["notice"][0], "pv.kill_ok")
        self.assertTrue(v.is_open)

    def test_K_forces_and_n_or_esc_cancel(self):
        v, calls = self._view()
        v.handle("K")
        self.assertTrue(v.view()["confirm"]["force"])
        v.handle("n")
        self.assertIsNone(v.view()["confirm"])
        v.handle("t")
        v.handle("\x1b")
        self.assertEqual(calls, [])
        self.assertTrue(v.is_open, "Esc while asking cancels the question only")

    def test_denied_is_reported(self):
        v, _ = self._view("denied")
        v.handle("t")
        v.handle("y")
        self.assertEqual(v.view()["notice"][0], "pv.kill_denied")

    def test_space_closes_the_view(self):
        v, _ = self._view()
        v.handle(" ")
        self.assertFalse(v.is_open)

    def test_kill_process_refuses_init_and_itself(self):
        self.assertEqual(tui_procs.kill_process(1), "refused")
        self.assertEqual(tui_procs.kill_process(0), "refused")
        self.assertEqual(tui_procs.kill_process(os.getpid()), "refused")

    def test_kill_process_maps_errors(self):
        with mock.patch.object(tui_procs.os, "kill", side_effect=ProcessLookupError):
            self.assertEqual(tui_procs.kill_process(4242), "gone")
        with mock.patch.object(tui_procs.os, "kill", side_effect=PermissionError):
            self.assertEqual(tui_procs.kill_process(4242), "denied")
        with mock.patch.object(tui_procs.os, "kill") as kill:
            self.assertEqual(tui_procs.kill_process(4242, force=True), "ok")
            kill.assert_called_once_with(4242, getattr(signal, "SIGKILL", signal.SIGTERM))

    def test_confirm_and_notice_are_drawn(self):
        v, _ = self._view()
        v.handle("t")
        t = Translator("en")
        panel, _ = tui_procs.procs_panel(v.view(), t, ui.THEMES["rog"], 100, 20)
        text = "\n".join(_render(panel, 100, 20))
        self.assertIn('End "p1" (PID 101)?', text)
        self.assertIn("y yes", text)

    def test_every_kill_text_in_8_languages(self):
        for key in ("pv.kill_ask", "pv.kill_force_ask", "pv.kill_yn", "pv.kill_ok", "pv.kill_denied",
                    "pv.kill_gone", "pv.kill_refused"):
            self.assertEqual(len(tui_procs.LABELS[key]), 8, key)


if __name__ == "__main__":
    unittest.main()
