"""Fleet sprint 2: connecting, preparing the collector and reading the stream.

A fake `ssh` (tests/fixtures/fake_ssh.py) runs the remote command in a temporary
"server home", so every path runs without a network.
"""

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

from rog_monitor import fleet, fleet_runner

FIXTURES = Path(__file__).parent / "fixtures"
SNAP = (FIXTURES / "snapshot-v1.json").read_text()


def wait_for(cond, timeout=10.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.home = root / "server-home"
        self.home.mkdir()
        self.log = root / "ssh.log"
        self.kh = root / "kh"
        # A tiny "collector": prints the fixture snapshot every 50 ms.
        self.collector = root / "collector.pyz"
        self.collector.write_text(
            "import sys,time\n"
            f"line = {json.dumps(json.dumps(json.loads(SNAP)))}\n"
            "for _ in range(1000):\n"
            "    print(line, flush=True); time.sleep(0.05)\n")
        self.sha = fleet_runner.file_sha256(self.collector)
        wrapper = root / "ssh"
        wrapper.write_text(f"#!/bin/sh\nexec {sys.executable} {FIXTURES / 'fake_ssh.py'} \"$@\"\n")
        wrapper.chmod(0o755)
        self.ssh = str(wrapper)
        self.env = {"FAKE_SSH_HOME": str(self.home), "FAKE_SSH_LOG": str(self.log),
                    "FAKE_SSH_MODE": "ok"}
        self._old = {k: os.environ.get(k) for k in self.env}
        os.environ.update(self.env)

    def tearDown(self):
        for k, v in self._old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def link(self, **kw):
        s = fleet.Server.from_dict({"alias": "Casa", "host": "10.0.0.5", "user": "ubuntu"})
        return fleet_runner.Link(s, collector=(self.collector, self.sha), ssh=self.ssh,
                                 known_hosts=self.kh, interval=0.5, **kw)

    def calls(self):
        return [json.loads(l) for l in self.log.read_text().splitlines()] if self.log.exists() else []


@unittest.skipIf(os.name == "nt", "the fake ssh is a POSIX shell script")
class Prepare(Base):
    def test_f4_collector_is_uploaded_and_checked(self):
        link = self.link()
        self.assertEqual(link.prepare(), "ready")
        remote = self.home / fleet.COLLECTOR_PATH
        self.assertEqual(remote.read_bytes(), self.collector.read_bytes())
        self.assertEqual(oct(remote.stat().st_mode & 0o777), "0o600")
        self.assertEqual(len(self.calls()), 3)  # check, upload, check again

    def test_f4_same_collector_is_not_uploaded_twice(self):
        self.link().prepare()
        n = len(self.calls())
        self.assertEqual(self.link().prepare(), "ready")
        self.assertEqual(len(self.calls()) - n, 1)  # only the check

    def test_every_call_is_strict_and_keys_only(self):
        self.link().prepare()
        for argv in self.calls():
            self.assertIn("BatchMode=yes", argv)
            self.assertIn("StrictHostKeyChecking=yes", argv)
            self.assertEqual(argv[argv.index("--") + 1], "10.0.0.5")

    def test_f1_unknown_key_stops_before_anything_runs(self):
        os.environ["FAKE_SSH_MODE"] = "unknown"
        link = self.link()
        self.assertEqual(link.prepare(), "host_key_unknown")
        self.assertFalse((self.home / ".cache").exists())

    def test_f2_changed_key(self):
        os.environ["FAKE_SSH_MODE"] = "changed"
        self.assertEqual(self.link().prepare(), "host_key_changed")

    def test_f3_password_server(self):
        os.environ["FAKE_SSH_MODE"] = "auth"
        self.assertEqual(self.link().prepare(), "auth_failed")

    def test_old_python_is_refused(self):
        old = self.home / "oldpy"
        old.write_text("#!/bin/sh\necho 306\necho missing\n")
        old.chmod(0o755)
        self.assertEqual(self.link(python="./oldpy").prepare(), "basic")

    @unittest.skipUnless(sys.platform.startswith("linux"), "basic mode reads /proc")
    def test_f5_server_without_python_streams_in_basic_mode(self):
        old = self.home / "oldpy"
        old.write_text("#!/bin/sh\necho 306\necho missing\n")
        old.chmod(0o755)
        link = self.link(python="./oldpy")
        link.start()
        try:
            self.assertTrue(wait_for(lambda: link.state == "online", 15), link.state)
            self.assertEqual(link.mode, "basic")
            self.assertIsNotNone(link.card["ram"])
            self.assertEqual(link.row()["mode"], "basic")
        finally:
            link.stop()
        self.assertFalse((self.home / ".cache").exists())   # nothing copied


@unittest.skipIf(os.name == "nt", "the fake ssh is a POSIX shell script")
class Streaming(Base):
    def test_f4_cards_arrive_and_go_online(self):
        link = self.link()
        link.start()
        try:
            self.assertTrue(wait_for(lambda: link.state == "online"))
            self.assertEqual(link.card["ram"], 40)
            self.assertEqual(link.snapshot["schema"], 1)
        finally:
            link.stop()
        self.assertTrue(wait_for(lambda: not link.alive()))

    def test_f9_unreachable_is_retried_with_backoff(self):
        os.environ["FAKE_SSH_MODE"] = "refused"
        delays = []
        link = self.link(sleep=lambda s: delays.append(s) or len(delays) >= 3)
        link.start()
        self.assertTrue(wait_for(lambda: len(delays) >= 3))
        link.stop()
        self.assertEqual(delays[:3], [2, 4, 8])
        self.assertEqual(link.state, "unreachable")

    def test_f2_changed_key_is_never_retried(self):
        os.environ["FAKE_SSH_MODE"] = "changed"
        delays = []
        link = self.link(sleep=lambda s: delays.append(s))
        link.start()
        self.assertTrue(wait_for(lambda: not link.alive()))
        self.assertEqual((link.state, delays), ("host_key_changed", []))

    def test_security_garbage_lines_do_not_break_the_link(self):
        self.collector.write_text(
            "import time\n"
            "print('\\x1b]0;pwned\\x07', flush=True)\n"
            "print('{\"schema\": 1, \"x\": NaN}', flush=True)\n"
            f"print({json.dumps(json.dumps({'schema': 1, 'sys': {'ram_percent': 12}}))}, flush=True)\n"
            "time.sleep(5)\n")
        link = self.link()
        link.collector = (self.collector, fleet_runner.file_sha256(self.collector))
        link.start()
        try:
            self.assertTrue(wait_for(lambda: link.card and link.card["ram"] == 12))
            self.assertEqual(link.bad_lines, 2)
        finally:
            link.stop()


@unittest.skipIf(os.name == "nt", "the fake ssh is a POSIX shell script")
class FleetOfMany(Base):
    def test_f8_many_servers_start_together(self):
        servers = [fleet.Server.from_dict({"alias": f"s{i}", "host": f"h{i}", "user": "u"})
                   for i in range(12)]
        f = fleet_runner.Fleet(servers, collector=(self.collector, self.sha), ssh=self.ssh,
                               known_hosts=self.kh, interval=0.5, max_opening=4)
        f.start()
        try:
            ok = wait_for(lambda: all(r["state"] == "online" for r in f.rows()), 30)
            self.assertTrue(ok, [(r["state"], r["error"]) for r in f.rows()])
            row = f.rows()[0]
            self.assertEqual(set(row), {"alias", "host", "state", "card", "since", "error", "tags", "mode"})
        finally:
            f.stop()

    def test_rows_keep_the_file_order(self):
        servers = [fleet.Server.from_dict({"alias": a, "host": "h", "user": "u"}) for a in ("b", "a")]
        f = fleet_runner.Fleet(servers, collector=(self.collector, self.sha), ssh=self.ssh,
                               known_hosts=self.kh)
        self.assertEqual([r["alias"] for r in f.rows()], ["b", "a"])
        self.assertEqual({r["state"] for r in f.rows()}, {"idle"})


if __name__ == "__main__":
    unittest.main()
