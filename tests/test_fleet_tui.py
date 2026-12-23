"""Fleet sprint 2: the TUI fleet view and the --fleet-* commands."""

import argparse
import io
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from rich.console import Console

from rog_monitor import fleet, fleet_cli, fleet_tui
from rog_monitor.fleet_alarms import Watcher
from rog_monitor.fleet_tui import FleetView, LABELS, ago, cycle_silence, until_tomorrow
from rog_monitor.i18n import Translator
from rog_monitor.keys import DOWN, ENTER, ESC, RIGHT

SNAP = json.loads((Path(__file__).parent / "fixtures" / "snapshot-v1.json").read_text())


def row(alias="Casa", state="online", card=True):
    return {"alias": alias, "host": "10.0.0.5", "state": state,
            "card": fleet.card(SNAP) if card else None, "since": 0, "error": "", "tags": []}


def text_of(renderable, width=120, height=40):
    con = Console(width=width, height=height, record=True, color_system=None, file=io.StringIO())
    con.print(renderable)
    return con.export_text()


class Labels(unittest.TestCase):
    def test_every_label_has_eight_languages(self):
        for key, tr in LABELS.items():
            self.assertEqual(set(tr), {"es", "en", "fr", "it", "pt", "zh", "ja", "ko"}, key)

    def test_every_state_has_a_label(self):
        for state in ("idle", "preparing", "connecting", "online", "unreachable", "host_key_unknown",
                      "host_key_changed", "auth_failed", "no_python", "error"):
            self.assertIn(f"fl.s.{state}", LABELS)


class Helpers(unittest.TestCase):
    def test_ago_units(self):
        self.assertEqual(ago(-5), "0 s")
        self.assertEqual(ago(42), "42 s")
        self.assertEqual(ago(120), "2 min")
        self.assertEqual(ago(7200), "2 h")
        self.assertEqual(ago(172800), "2 d")

    def test_meter_and_pct_style_none(self):
        self.assertEqual(fleet_tui._pct_style(None), "grey58")
        self.assertIn("N/A", text_of(fleet_tui._meter("CPU", None)))

    def test_until_tomorrow_is_at_least_one_minute(self):
        # Fixed noon timestamp -> 21 h until 09:00 tomorrow.
        noon = time.mktime((2026, 6, 15, 12, 0, 0, 0, 0, -1))
        self.assertEqual(until_tomorrow(noon, hour=9), 21 * 3600)
        self.assertGreaterEqual(until_tomorrow(hour=0), 60)

    def test_cycle_silence_steps_through_durations(self):
        now = [1_000_000.0]
        w = Watcher(notify=lambda *_: None, clock=lambda: now[0])
        cycle_silence(w, "a")  # off -> 1 h
        self.assertEqual(w._quiet["a"] - now[0], 3600)
        cycle_silence(w, "a")  # 1 h -> 8 h
        self.assertEqual(w._quiet["a"] - now[0], 8 * 3600)
        cycle_silence(w, "a")  # 8 h -> until tomorrow
        self.assertGreaterEqual(w._quiet["a"] - now[0], 60)
        # Push past 8 h so next step unsilences.
        w.silence("a", 9 * 3600)
        cycle_silence(w, "a")
        self.assertNotIn("a", w._quiet)


class Cards(unittest.TestCase):
    def setUp(self):
        self.t = Translator("en")
        self.view = FleetView()

    def test_f6_card_shows_the_numbers(self):
        out = text_of(self.view.render([row()], self.t, 120, 40, now=0))
        self.assertIn("Casa", out)
        self.assertIn("online", out)
        self.assertIn("40.0%", out)     # RAM
        self.assertIn("69°C", out)
        self.assertIn("1 servers · 1 online", out)

    def test_f5_basic_mode_is_named_on_the_card(self):
        r = dict(row(), mode="basic")
        out = text_of(self.view.render([r], self.t, 120, 40, now=0))
        self.assertIn("basic mode (no Python)", out)
        self.assertNotIn("basic mode", text_of(self.view.render([row()], self.t, 120, 40, now=0)))

    def test_f2_changed_key_is_loud(self):
        out = text_of(self.view.render([row(state="host_key_changed", card=False)], self.t, 120, 40, now=0))
        self.assertIn("IDENTITY CHANGED", out)

    def test_f3_password_server_says_keys_only(self):
        out = text_of(self.view.render([row(state="auth_failed", card=False)], self.t, 120, 40, now=0))
        self.assertIn("keys only", out)

    def test_empty_fleet_says_how_to_add(self):
        out = text_of(self.view.render([], self.t, 120, 40))
        self.assertIn("--fleet-add", out)

    def test_many_cards_fit_in_columns(self):
        rows = [row(alias=f"s{i}") for i in range(7)]
        out = text_of(self.view.render(rows, self.t, 120, 60, now=0), width=120, height=60)
        self.assertEqual(self.view.cols, 3)
        for i in range(7):
            self.assertIn(f"s{i}", out)

    def test_security_server_text_cannot_write_escape_codes(self):
        snap = dict(SNAP, cpu=dict(SNAP["cpu"], model="\x1b]0;pwned\x07Evil"))
        r = row()
        r["card"] = fleet.card(fleet.parse_line(json.dumps(snap)))
        self.view.open = "Casa"
        out = text_of(self.view.render([r], self.t, 120, 40, snapshot_of=lambda a: snap))
        self.assertNotIn("\x1b]0", out)

    def test_offline_card_shows_since_age(self):
        r = row(state="unreachable", card=False)
        r["since"] = 100
        out = text_of(self.view.render([r], self.t, 120, 40, now=220))
        self.assertIn("2 min ago", out)

    def test_online_card_without_data_shows_waiting(self):
        out = text_of(self.view.render([row(state="online", card=False)], self.t, 120, 40, now=0))
        self.assertIn("Waiting for data from the server", out)

    def test_card_shows_alarms_and_silenced_status(self):
        panel = fleet_tui.card_panel(row(), self.t, selected=False, now=100,
                                     alarms=(["CPU 98%"], 100 + 3600))
        self.assertEqual(panel.border_style, "red")
        out = text_of(panel)
        self.assertIn("CPU 98%", out)
        self.assertIn("silenced 1 h", out)

    def test_narrow_terminal_uses_single_column(self):
        rows = [row("a"), row("b")]
        out = text_of(self.view.render(rows, self.t, 30, 40, now=0), width=40, height=40)
        self.assertEqual(self.view.cols, 1)
        self.assertIn("a", out)
        self.assertIn("b", out)


class Keys(unittest.TestCase):
    def setUp(self):
        self.view = FleetView()
        self.rows = [row("a"), row("b", state="host_key_unknown", card=False), row("c")]

    def test_moving_and_opening(self):
        self.view.cols = 2
        self.assertIsNone(self.view.handle(RIGHT, self.rows))
        self.assertEqual(self.view.selected, 1)
        self.view.handle(DOWN, self.rows)
        self.assertEqual(self.view.selected, 2)  # clamped to the last card
        self.view.handle(ENTER, self.rows)
        self.assertEqual(self.view.open, "c")
        self.view.handle(" ", self.rows)
        self.assertIsNone(self.view.open)

    def test_right_click_goes_back(self):
        self.view.open = "a"
        self.view.handle("MOUSE:right:3:4", self.rows)
        self.assertIsNone(self.view.open)

    def test_f1_a_asks_for_the_fingerprint_only_on_a_new_server(self):
        self.assertIsNone(self.view.handle("a", self.rows))   # "a" is online
        self.view.selected = 1
        self.assertEqual(self.view.handle("a", self.rows), ("scan", "b"))

    def test_f1_accepting_needs_y(self):
        self.view.keys = ("b", [("ssh-ed25519", "AAAA", "SHA256:x")])
        self.assertIsNone(self.view.handle("x", self.rows))
        self.assertIsNotNone(self.view.keys)
        self.assertEqual(self.view.handle("y", self.rows), ("accept", "b", "ssh-ed25519", "AAAA"))
        self.assertIsNone(self.view.keys)

    def test_no_and_escape_cancel(self):
        for key in ("n", ESC):
            self.view.keys = ("b", [("ssh-ed25519", "AAAA", "SHA256:x")])
            self.assertIsNone(self.view.handle(key, self.rows))
            self.assertIsNone(self.view.keys)

    def test_prompt_shows_the_fingerprint(self):
        self.view.keys = ("b", [("ssh-ed25519", "AAAA", "SHA256:abc")])
        out = text_of(self.view.render(self.rows, Translator("es"), 120, 40))
        self.assertIn("SHA256:abc", out)
        self.assertIn("y: aceptar", out)

    def test_quit_and_retry(self):
        self.assertEqual(self.view.handle("r", self.rows), ("retry", "a"))
        self.assertEqual(self.view.handle("m", self.rows), ("silence", "a"))
        self.assertEqual(self.view.handle("q", self.rows), ("quit",))

    def test_empty_prompt_shows_no_key_message(self):
        self.view.keys = ("b", [])
        out = text_of(self.view.render(self.rows, Translator("en"), 120, 40))
        self.assertIn("did not answer with a key", out)

    def test_mouse_non_right_click_is_ignored(self):
        self.assertIsNone(self.view.handle("MOUSE:left:1:1", self.rows))

    def test_open_detail_handles_retry_silence_and_other_keys(self):
        self.view.open = "a"
        self.assertEqual(self.view.handle("r", self.rows), ("retry", "a"))
        self.assertEqual(self.view.handle("m", self.rows), ("silence", "a"))
        self.assertIsNone(self.view.handle("x", self.rows))
        self.assertEqual(self.view.open, "a")

    def test_empty_rows_actions_do_nothing(self):
        self.assertIsNone(self.view.handle("r", []))
        self.assertEqual(self.view.handle("q", []), ("quit",))

    def test_render_closes_missing_open_server(self):
        self.view.open = "gone"
        out = text_of(self.view.render(self.rows, Translator("en"), 120, 40, now=0))
        self.assertIsNone(self.view.open)
        self.assertIn("3 servers", out)


class Detail(unittest.TestCase):
    def test_f10_f11_detail_shows_disks_and_processes(self):
        view = FleetView()
        view.open = "Casa"
        out = text_of(view.render([row()], Translator("en"), 120, 50, snapshot_of=lambda a: SNAP))
        self.assertIn("DISKS", out)
        self.assertIn("PROCESSES", out)
        self.assertIn("process-1", out)
        self.assertIn("/mnt/disk0", out)
        self.assertIn("Esc · space · right click: back", out)


    def test_idle_server_shows_its_biggest_processes(self):
        view = FleetView()
        view.open = "Casa"
        snap = dict(SNAP, procs=[], procs_mem=[{"pid": 400, "name": "postgres", "mem_mb": 900}])
        out = text_of(view.render([row()], Translator("en"), 120, 50, snapshot_of=lambda a: snap))
        self.assertIn("postgres", out)

    def test_detail_without_snapshot_shows_waiting(self):
        view = FleetView()
        view.open = "Casa"
        out = text_of(view.render([row()], Translator("en"), 120, 40, snapshot_of=lambda a: None))
        self.assertIn("Waiting for data from the server", out)

    def test_detail_shows_alarms_silenced_limits_and_skips_bad_disks(self):
        view = FleetView()
        view.open = "Casa"
        snap = dict(SNAP, sys=dict(SNAP["sys"], disks=["bad", {"mount": "/", "percent": 50, "used_gb": 10, "total_gb": 20}]))
        limits = {"cpu": 90, "ram": 85, "disk": 80, "temp": 75, "load": None, "down_min": 5}
        out = text_of(view.render(
            [row()], Translator("en"), 120, 50,
            snapshot_of=lambda a: snap,
            alarms_of=lambda a: (["RAM 95%"], time.time() + 3600),
            limits_of=lambda a: limits,
        ))
        self.assertIn("ALARMS: RAM 95%", out)
        self.assertIn("silenced", out)
        self.assertIn("thresholds:", out)
        self.assertIn("load off", out)
        self.assertIn("CPU 90%", out)


class RunLoop(unittest.TestCase):
    def _run_with_keys(self, keys, state="host_key_unknown"):
        server = fleet.Server("Casa", "10.0.0.5", "ubuntu")
        rows = [row("Casa", state=state, card=(state == "online"))]
        fake_link = MagicMock(server=server, snapshot=SNAP if state == "online" else None)
        fake_fleet = MagicMock()
        fake_fleet.rows.return_value = rows
        fake_fleet.link.return_value = fake_link
        fake_fleet.scan_keys.return_value = [("ssh-ed25519", "AAAA", "SHA256:test")]

        seq = iter(keys)

        class FakeKeys:
            def __init__(self, mouse=True):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def get(self, timeout=0.2):
                item = next(seq)
                if isinstance(item, BaseException):
                    raise item
                return item

        class FakeLive:
            def __init__(self, *args, **kwargs):
                self.frames = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def update(self, renderable, refresh=True):
                self.frames.append(renderable)

        class SyncThread:
            def __init__(self, target, daemon=True):
                self._target = target

            def start(self):
                self._target()

        fake_console = MagicMock(width=120, height=40)
        with patch("rich.console.Console", return_value=fake_console), \
             patch("rich.live.Live", FakeLive), \
             patch("rog_monitor.keys.KeyReader", FakeKeys), \
             patch("rog_monitor.fleet_collector.build", return_value=object()), \
             patch("rog_monitor.fleet_runner.Fleet", return_value=fake_fleet), \
             patch("rog_monitor.fleet_alarms.shutil.which", return_value=None), \
             patch("rog_monitor.fleet.accept_host_key") as mock_accept, \
             patch("threading.Thread", SyncThread):
            rc = fleet_tui.run(Translator("en"), servers=[server])
        return rc, fake_fleet, mock_accept

    def test_run_handles_scan_accept_retry_silence_detail_and_quit(self):
        rc, fake_fleet, mock_accept = self._run_with_keys(
            ["a", "y", "r", "m", ENTER, ESC, None, "q"],
            state="host_key_unknown",
        )
        self.assertEqual(rc, 0)
        fake_fleet.start.assert_called_once()
        fake_fleet.scan_keys.assert_called_once_with("Casa")
        mock_accept.assert_called_once_with(
            fake_fleet.link.return_value.server, "ssh-ed25519", "AAAA"
        )
        self.assertEqual(fake_fleet.restart.call_count, 2)
        fake_fleet.stop.assert_called_once()

    def test_run_stops_cleanly_on_keyboard_interrupt(self):
        rc, fake_fleet, _ = self._run_with_keys([KeyboardInterrupt()], state="online")
        self.assertEqual(rc, 0)
        fake_fleet.stop.assert_called_once()


class Cli(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / "fleet.json"
        self.kh = Path(self.dir.name) / "kh"

    def tearDown(self):
        self.dir.cleanup()

    def run_cli(self, **kw):
        ns = argparse.Namespace(fleet=False, fleet_add=None, fleet_key=None, fleet_remove=None,
                                fleet_list=False, fleet_alarm=None, lang="en", interval=None)
        for k, v in kw.items():
            setattr(ns, k, v)
        out, err = io.StringIO(), io.StringIO()
        rc = fleet_cli.main(ns, out=out, err=err, path=self.path, known_hosts=self.kh)
        return rc, out.getvalue(), err.getvalue()

    def test_targets(self):
        self.assertEqual(fleet_cli.parse_target("ubuntu@10.0.0.5"),
                         {"user": "ubuntu", "host": "10.0.0.5", "port": 22})
        self.assertEqual(fleet_cli.parse_target("admin@srv.example.com:2222")["port"], 2222)
        self.assertEqual(fleet_cli.parse_target("u@[2001:db8::1]:22")["host"], "2001:db8::1")
        for bad in ("10.0.0.5", "u@", "@h", "u@h:", "u@h:abc"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                fleet_cli.parse_target(bad)

    def test_a_file_with_an_error_is_never_written_over(self):
        good = '{"alias": "Casa", "host": "10.0.0.5", "user": "u"}'
        for text in (f'{{"servers": [{good},]}}', f'{{"servers": [{good}, {{"alias": "x"}}]}}',
                     f'{{"Servers": [{good}]}}', "[]", ""):
            for change in ({"fleet_add": ["new", "u@h3"]}, {"fleet_remove": "Casa"},
                           {"fleet_alarm": ["Casa", "cpu", "80"]}):
                with self.subTest(text=text, change=change):
                    self.path.write_text(text, encoding="utf-8")
                    rc, _, err = self.run_cli(**change)
                    self.assertEqual(rc, 2)
                    self.assertIn(str(self.path), err)
                    self.assertEqual(self.path.read_text(encoding="utf-8"), text)

    def test_add_list_remove(self):
        self.assertEqual(self.run_cli(fleet_add=["Casa", "ubuntu@10.0.0.5"])[0], 0)
        self.assertEqual(self.run_cli(fleet_add=["AWS", "admin@ec2.example.com:2222"],
                                      fleet_key="/k/aws.pem")[0], 0)
        rc, out, _ = self.run_cli(fleet_list=True)
        self.assertIn("Casa\tubuntu@10.0.0.5:22", out)
        self.assertIn("AWS\tadmin@ec2.example.com:2222", out)
        self.assertEqual(fleet.load(self.path)[1].identity, "/k/aws.pem")
        fleet.accept_host_key(fleet.load(self.path)[0], "ssh-ed25519",
                              "AAAAC3NzaC1lZDI1NTE5AAAAIEF+xiE5RvPo3c2qwiq/d9bXPoEV0xDkEAhCA7QB2+MG", self.kh)
        self.assertEqual(self.run_cli(fleet_remove="casa")[0], 0)
        self.assertEqual([s.alias for s in fleet.load(self.path)], ["AWS"])
        self.assertEqual(self.kh.read_text(), "")

    def test_security_bad_input_is_refused(self):
        rc, _, err = self.run_cli(fleet_add=["x", "u@-oProxyCommand=id"])
        self.assertEqual(rc, 2)
        self.assertIn("invalid host", err)
        self.assertFalse(self.path.exists())

    def test_duplicate_alias_is_refused(self):
        self.run_cli(fleet_add=["Casa", "u@h"])
        self.assertEqual(self.run_cli(fleet_add=["casa", "u@h2"])[0], 2)

    def test_removing_an_unknown_alias(self):
        self.assertEqual(self.run_cli(fleet_remove="nope")[0], 2)


if __name__ == "__main__":
    unittest.main()
