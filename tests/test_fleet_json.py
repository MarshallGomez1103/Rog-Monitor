"""Fleet sprint 5: `monitor --fleet-json`, the stream behind the desktop "Servers" view."""

import io
import json
import os
import threading
import unittest
from pathlib import Path

from rog_monitor import fleet, fleet_json, fleet_runner
from rog_monitor.fleet_alarms import Watcher
from rog_monitor.fleet_tui import cycle_silence

from test_fleet_runner import Base, wait_for

SNAP = json.loads((Path(__file__).parent / "fixtures" / "snapshot-v1.json").read_text())


class FakeLink:
    def __init__(self, snap):
        self.snapshot = snap


class FakeFleet:
    def __init__(self, rows, snaps):
        self._rows, self._snaps = rows, snaps
        self.restarted, self.started, self.stopped = [], False, False

    def rows(self):
        return [dict(r) for r in self._rows]

    def link(self, alias):
        return FakeLink(self._snaps.get(alias)) if any(r["alias"] == alias for r in self._rows) else None

    def start(self):
        self.started = True

    def stop(self):
        self.stopped = True

    def restart(self, alias):
        self.restarted.append(alias)


def row(alias="Casa", state="online"):
    return {"alias": alias, "host": "10.0.0.5", "state": state, "card": fleet.card(SNAP),
            "since": 0, "error": "", "tags": ["home"], "mode": "full"}


def servers(*aliases):
    return [fleet.Server.from_dict({"alias": a, "host": "10.0.0.5", "user": "u", "alarms": {"disk": 80}})
            for a in aliases]


class Frame(unittest.TestCase):
    def test_f10_every_server_has_its_card_disks_procs_and_limits(self):
        fl = FakeFleet([row()], {"Casa": SNAP})
        w = Watcher(notify=lambda *a: None)
        out = fleet_json.frame(fl, servers("Casa"), w, 100.0)
        self.assertEqual(out["schema"], 1)
        s = out["servers"][0]
        self.assertEqual((s["alias"], s["state"], s["mode"], s["tags"]), ("Casa", "online", "full", ["home"]))
        self.assertEqual(s["card"]["ram"], fleet.card(SNAP)["ram"])
        self.assertTrue(s["disks"])
        self.assertLessEqual(len(s["procs"]), fleet_json.MAX_PROCS)
        self.assertEqual(s["limits"]["disk"], 80)
        self.assertEqual(s["alarms"], [])
        self.assertIsNone(s["silenced_until"])
        json.dumps(out, allow_nan=False)

    def test_security_names_from_the_server_are_cleaned(self):
        snap = {"schema": 1, "procs": [{"pid": 1, "name": "\x1b]0;pwned\x07evil", "cpu_core": "x", "mem_mb": 5}],
                "sys": {"disks": [{"mount": "/\x1b[31m", "percent": float("nan")}, "junk"]}}
        fl = FakeFleet([row()], {"Casa": snap})
        s = fleet_json.frame(fl, servers("Casa"), Watcher(notify=lambda *a: None), 0)["servers"][0]
        self.assertNotIn("\x1b", json.dumps(s))
        self.assertIsNone(s["procs"][0]["cpu"])
        self.assertIsNone(s["disks"][0]["percent"])
        self.assertEqual(len(s["disks"]), 1)

    def test_no_snapshot_yet_gives_empty_lists(self):
        fl = FakeFleet([row(state="connecting")], {})
        s = fleet_json.frame(fl, servers("Casa"), Watcher(notify=lambda *a: None), 0)["servers"][0]
        self.assertEqual((s["disks"], s["procs"]), ([], []))


class Commands(unittest.TestCase):
    def setUp(self):
        self.fl = FakeFleet([row()], {"Casa": SNAP})
        self.w = Watcher(notify=lambda *a: None, clock=lambda: 1000.0)

    def test_retry_and_silence(self):
        self.assertEqual(fleet_json.handle('{"cmd":"retry","alias":"Casa"}', self.fl, self.w, cycle_silence), "retry")
        self.assertEqual(self.fl.restarted, ["Casa"])
        self.assertEqual(fleet_json.handle('{"cmd":"silence","alias":"Casa"}', self.fl, self.w, cycle_silence), "silence")
        self.assertTrue(self.w.silenced("Casa"))

    def test_garbage_and_unknown_servers_are_ignored(self):
        for line in ("", "nope", "[]", '{"cmd":"retry"}', '{"cmd":"retry","alias":"Other"}',
                     '{"cmd":"rm -rf","alias":"Casa"}', "[" * 100000):
            self.assertIsNone(fleet_json.handle(line, self.fl, self.w, cycle_silence), line[:20])
        self.assertEqual(self.fl.restarted, [])


class Stream(unittest.TestCase):
    def test_f10_stream_writes_lines_and_stops_when_stdin_closes(self):
        fl = FakeFleet([row()], {"Casa": SNAP})
        out = io.StringIO()
        stdin = io.StringIO('{"cmd":"retry","alias":"Casa"}\n')
        rc = fleet_json.stream(servers("Casa"), fl, Watcher(notify=lambda *a: None), cycle_silence,
                               out=out, stdin=stdin, interval=5.0)
        self.assertEqual(rc, 0)
        self.assertTrue(fl.started and fl.stopped)
        self.assertEqual(fl.restarted, ["Casa"])
        first = json.loads(out.getvalue().splitlines()[0])
        self.assertEqual(first["servers"][0]["alias"], "Casa")


@unittest.skipIf(os.name == "nt", "the fake ssh is a POSIX shell script")
class EndToEnd(Base):
    def test_f10_real_links_reach_the_desktop_stream(self):
        srv = [fleet.Server.from_dict({"alias": "Casa", "host": "10.0.0.5", "user": "ubuntu"})]
        fl = fleet_runner.Fleet(srv, collector=(self.collector, self.sha), ssh=self.ssh,
                                known_hosts=self.kh, interval=0.5)
        r, w = os.pipe()
        out = io.StringIO()
        stop = threading.Event()
        with os.fdopen(r) as stdin:
            th = threading.Thread(target=fleet_json.stream, args=(srv, fl, Watcher(notify=lambda *a: None),
                                                                 cycle_silence),
                                  kwargs={"out": out, "stdin": stdin, "interval": 0.2, "tick": stop})
            th.start()
            try:
                ok = wait_for(lambda: '"online"' in out.getvalue() and '"procs": [{' in out.getvalue(), 20)
                self.assertTrue(ok, out.getvalue()[-500:])
            finally:
                os.close(w)
                th.join(15)
        self.assertFalse(th.is_alive())
        self.assertTrue(wait_for(lambda: not fl.link("Casa").alive(), 10))


if __name__ == "__main__":
    unittest.main()
