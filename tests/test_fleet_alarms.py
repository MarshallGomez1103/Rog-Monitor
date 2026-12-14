"""Fleet sprint 3: alarms per server (stories F-13, F-14, F-15)."""

import unittest

from rog_monitor import fleet
from rog_monitor.fleet_alarms import DEFAULTS, Watcher


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def srv(alias="AWS-db", alarms=None):
    d = {"alias": alias, "host": "h", "user": "u"}
    if alarms is not None:
        d["alarms"] = alarms
    return fleet.Server.from_dict(d)


def row(alias="AWS-db", state="online", **card):
    base = {"cpu": 10, "ram": 20, "disk": 30, "temp": 40, "load": 0.5}
    base.update(card)
    return {"alias": alias, "state": state, "card": base}


class Config(unittest.TestCase):
    def test_f13_each_server_keeps_its_own_thresholds(self):
        s = srv(alarms={"disk": 90, "temp": None})
        self.assertEqual(s.alarms["disk"], 90)
        self.assertIsNone(s.alarms["temp"])          # off for this server
        self.assertEqual(s.alarms["cpu"], DEFAULTS["cpu"])
        self.assertEqual(fleet.Server.from_dict(s.to_dict()), s)

    def test_defaults_are_not_written_back(self):
        self.assertNotIn("alarms", srv().to_dict())
        self.assertEqual(srv(alarms={"disk": 80}).to_dict()["alarms"], {"disk": 80})

    def test_bad_thresholds_are_refused(self):
        for bad in ({"disk": 150}, {"disk": -1}, {"cpu": "90"}, {"nope": 3}, {"down_min": 0},
                    {"load": True}, "x"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                srv(alarms=bad)


class Firing(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.sent = []
        self.w = Watcher(notify=lambda title, body: self.sent.append((title, body)),
                         clock=self.clock, hold=120)
        self.s = srv(alarms={"disk": 90})

    def tick(self, seconds, **card):
        self.clock.now += seconds
        return self.w.check([self.s], [row(**card)])

    def test_f14_fires_once_after_holding_two_minutes(self):
        self.tick(0, disk=91)
        self.assertEqual(self.sent, [])
        self.tick(119, disk=91)
        self.assertEqual(self.sent, [])
        self.tick(2, disk=91)
        self.assertEqual(self.sent, [("AWS-db", "disk 91%")])
        self.tick(600, disk=95)
        self.assertEqual(len(self.sent), 1)              # once per episode
        self.assertEqual(self.w.active("AWS-db"), ["disk 95%"])

    def test_a_short_spike_does_not_fire(self):
        self.tick(0, disk=95)
        self.tick(60, disk=50)
        self.tick(200, disk=50)
        self.assertEqual(self.sent, [])

    def test_episode_ends_below_threshold_minus_margin_then_can_fire_again(self):
        self.tick(0, disk=91)
        self.tick(121, disk=91)
        self.tick(10, disk=88)                           # inside the margin: still on
        self.assertEqual(self.w.active("AWS-db"), ["disk 88%"])
        self.tick(10, disk=80)
        self.assertEqual(self.w.active("AWS-db"), [])
        self.tick(10, disk=92)
        self.tick(121, disk=92)
        self.assertEqual(len(self.sent), 2)

    def test_f13_a_metric_turned_off_never_fires(self):
        self.s = srv(alarms={"temp": None})
        self.tick(0, temp=99)
        self.tick(500, temp=99)
        self.assertEqual(self.sent, [])

    def test_server_down_fires_after_its_minutes(self):
        self.s = srv(alarms={"down_min": 5})
        self.clock.now += 1
        self.w.check([self.s], [row(state="unreachable")])
        self.clock.now += 299
        self.w.check([self.s], [row(state="unreachable")])
        self.assertEqual(self.sent, [])
        self.clock.now += 2
        self.w.check([self.s], [row(state="unreachable")])
        self.assertEqual(self.sent, [("AWS-db", "down 5 min")])

    def test_changed_host_key_fires_at_once(self):
        self.clock.now += 1
        self.w.check([self.s], [row(state="host_key_changed")])
        self.assertEqual(self.sent, [("AWS-db", "host key changed")])

    def test_f15_silenced_server_stays_quiet_until_the_time(self):
        self.w.silence("AWS-db", 3600)
        self.tick(0, disk=95)
        self.tick(200, disk=95)
        self.assertEqual(self.sent, [])
        self.assertTrue(self.w.silenced("AWS-db"))
        self.tick(3600, disk=95)                         # silence over, still high
        self.assertEqual(len(self.sent), 1)

    def test_silence_does_not_hide_the_card_badge(self):
        self.w.silence("AWS-db", 3600)
        self.tick(0, disk=95)
        self.tick(200, disk=95)
        self.assertEqual(self.w.active("AWS-db"), ["disk 95%"])

    def test_missing_values_never_fire(self):
        self.tick(0, disk=None)
        self.tick(500, disk=None)
        self.assertEqual(self.sent, [])


if __name__ == "__main__":
    unittest.main()


class Tui(unittest.TestCase):
    def test_card_shows_active_alarm_and_silence(self):
        import io
        from rich.console import Console
        from rog_monitor.fleet_tui import FleetView
        from rog_monitor.i18n import Translator
        r = {"alias": "AWS-db", "host": "h", "state": "online", "since": 0, "error": "", "tags": [],
             "card": {"cpu": 10, "ram": 20, "disk": 95, "temp": 40, "load": 0.5, "uptime_h": 1}}
        con = Console(width=120, record=True, color_system=None, file=io.StringIO())
        con.print(FleetView().render([r], Translator("en"), 120, 40, now=0,
                                     alarms_of=lambda a: (["disk 95%"], 3600)))
        out = con.export_text()
        self.assertIn("⚠ disk 95%", out)
        self.assertIn("silenced 1 h", out)

    def test_m_cycles_silence(self):
        from rog_monitor.fleet_tui import FleetView, cycle_silence
        clock = Clock()
        w = Watcher(notify=lambda *a: None, clock=clock)
        view = FleetView()
        self.assertEqual(view.handle("m", [row()]), ("silence", "AWS-db"))
        cycle_silence(w, "AWS-db")
        self.assertAlmostEqual(w._quiet["AWS-db"] - clock.now, 3600)
        cycle_silence(w, "AWS-db")
        self.assertAlmostEqual(w._quiet["AWS-db"] - clock.now, 8 * 3600)
        cycle_silence(w, "AWS-db")
        self.assertGreater(w._quiet["AWS-db"] - clock.now, 60)
        cycle_silence(w, "AWS-db")
        self.assertFalse(w.silenced("AWS-db"))

    def test_detail_lists_the_thresholds(self):
        import io
        from rich.console import Console
        from rog_monitor.fleet_tui import FleetView
        from rog_monitor.i18n import Translator
        r = {"alias": "AWS-db", "host": "h", "state": "online", "since": 0, "error": "", "tags": [],
             "card": {"cpu": 10, "ram": 20}}
        v = FleetView()
        v.open = "AWS-db"
        con = Console(width=140, record=True, color_system=None, file=io.StringIO())
        con.print(v.render([r], Translator("en"), 140, 40, limits_of=lambda a: srv(alarms={"temp": None}).alarms))
        out = con.export_text()
        self.assertIn("thresholds: CPU 95% · RAM 90% · disk 90% · temp off · load off · down 5 min", out)


class Cli(unittest.TestCase):
    def test_f13_set_and_clear_a_threshold_from_the_command_line(self):
        import argparse
        import io
        import tempfile
        from pathlib import Path
        from rog_monitor import fleet_cli
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "fleet.json"
            fleet.save([srv()], path)

            def run(alarm):
                ns = argparse.Namespace(fleet=False, fleet_add=None, fleet_key=None, fleet_remove=None,
                                        fleet_list=False, fleet_alarm=alarm, lang="en", interval=None)
                return fleet_cli.main(ns, out=io.StringIO(), err=io.StringIO(), path=path)

            self.assertEqual(run(["aws-db", "disk", "80"]), 0)
            self.assertEqual(fleet.load(path)[0].alarms["disk"], 80)
            self.assertEqual(run(["AWS-db", "temp", "off"]), 0)
            self.assertIsNone(fleet.load(path)[0].alarms["temp"])
            self.assertEqual(run(["AWS-db", "disk", "default"]), 0)
            self.assertEqual(fleet.load(path)[0].alarms["disk"], DEFAULTS["disk"])
            self.assertEqual(run(["AWS-db", "disk", "500"]), 2)
            self.assertEqual(run(["nope", "disk", "80"]), 2)
            self.assertEqual(run(["AWS-db", "nope", "80"]), 2)
