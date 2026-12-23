"""What the log of an incident keeps and what it drops. Names are made up; nothing real is read."""

import getpass
import json
import os
import socket
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import incidents
from rog_monitor import last_shutdown as ls

AT = 1_700_000_000.0


class LogText(unittest.TestCase):
    def setUp(self):
        for p in (mock.patch.object(getpass, "getuser", lambda: "secretuser"),
                  mock.patch.object(socket, "gethostname", lambda: "example-host.lan"),
                  mock.patch.dict(os.environ, {"HOME": "/home/sam"})):
            p.start()
            self.addCleanup(p.stop)

    def test_paths_arguments_secrets_and_names_leave_no_trace(self):
        for line, kept in (
            ("Started app - /home/secretuser/My Games/a b.bin movie of ana.mkv", "Started app - …"),
            ("Running game.bin --profile holiday", "Running game.bin …"),
            ("Opened Z:\\users\\secretuser\\save.dat", "Opened …"),
            ("Launch command line: game holiday.sav", "Launch …"),
            ("login api_key=abc123 done", "login …"),
            ("wlan0: associate with 0a:1B:2c:3d:4E:5f", "wlan0: associate with …"),
            ("SecretUser on EXAMPLE-HOST, then example-host.lan", "user on host, then host"),
            ("session of sam: same sample", "session of user: same sample"),
        ):
            self.assertEqual(incidents._clean(line), kept)

    def test_ordinary_system_lines_stay_whole(self):
        for line in ("game.bin[4242]: segfault at 0 ip 0000000000000000 error 4",
                     "NVRM: Xid (PCI:0000:01:00): 79, GPU has fallen off the bus.",
                     "nvme0n1: I/O error, x86-64 status -5", "Process 4242 (game.bin) dumped core."):
            self.assertEqual(incidents._clean(line), line)

    def journal(self, *entries):
        asked = []

        def run(argv, _timeout):
            asked.append(argv)
            return "".join(json.dumps(dict(e, _BOOT_ID="b", __REALTIME_TIMESTAMP=str(int(AT * 1e6)))) + "\n"
                           for e in entries)

        with mock.patch.object(ls, "run_journal", run):
            lines = incidents._log_lines({"id": "crash-1700000000000000-42", "ts": AT, "kind": "app_crash",
                                          "program": "a-very-long-program-name"})
        return asked[0], lines

    def test_a_long_stack_trace_is_read_whole_and_then_bounded(self):
        stack = "\n".join(["Process 42 (game) dumped core.", *(f"#{i} frame" for i in range(500))])
        argv, lines = self.journal({"MESSAGE": "before", "_PID": "1", "SYSLOG_IDENTIFIER": "systemd"},
                                   {"MESSAGE": stack, "SYSLOG_IDENTIFIER": "systemd-coredump"})
        self.assertIn("--all", argv)  # without it journalctl gives null for a message over 4 KiB
        self.assertIn("before", lines[0])  # one trace does not push out what led to it
        self.assertEqual(len(lines), 1 + incidents.MESSAGE_LINES)
        self.assertIn("#0 frame", lines[2])  # the thread that crashed comes first

    def test_the_traces_of_other_crashes_do_not_push_out_what_led_to_this_one(self):
        def dump(pid):
            text = "\n".join([f"Process {pid} (game) dumped core.", *(f"#{i} frame" for i in range(60))])
            return {"MESSAGE": text, "SYSLOG_IDENTIFIER": "systemd-coredump"}

        early = {"MESSAGE": "early warning", "_TRANSPORT": "kernel"}
        _argv, lines = self.journal(early, *(dump(pid) for pid in (4, 420, *range(100, 113))), dump(42))
        self.assertIn("early warning", lines[0])
        # fifteen other crashes (also pids that start or end alike) in one line each, this one in full
        self.assertEqual(len(lines), 1 + 15 + incidents.MESSAGE_LINES)

    def test_only_the_system_warnings_and_the_program_itself_are_quoted(self):
        _argv, lines = self.journal(
            {"MESSAGE": "chatter", "SYSLOG_IDENTIFIER": "browser", "PRIORITY": "6"},
            {"MESSAGE": "warning", "SYSLOG_IDENTIFIER": "browser", "PRIORITY": "4"},
            {"MESSAGE": "own", "SYSLOG_IDENTIFIER": "a-very-long-pro", "PRIORITY": "6"},
            {"MESSAGE": "typed", "_TRANSPORT": "audit", "_PID": "1"})
        self.assertEqual([line.split(": ", 1)[1] for line in lines], ["warning", "own"])


class Store(unittest.TestCase):
    def test_many_crashes_never_push_out_an_older_power_off(self):
        items = [{"id": f"crash-{i}", "kind": "app_crash", "ts": 100.0 + i} for i in reversed(range(60))]  # newest first, as gathered
        kept = incidents._newest(items + [{"id": "shutdown-1", "kind": "shutdown", "ts": 1.0}])
        self.assertEqual(len(kept), incidents.LIMIT)
        self.assertEqual((kept[0]["id"], kept[-1]["id"]), ("crash-59", "shutdown-1"))

    def test_an_export_that_cannot_replace_its_target_leaves_no_half_file(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(incidents, "_files",
                                                                     lambda _item: [("a.txt", b"a", "")]):
            (Path(tmp) / "taken.zip").mkdir()  # a folder cannot be replaced by the zip
            reply = incidents._export({}, str(Path(tmp) / "taken.zip"))
            self.assertEqual(reply, {"ok": False, "code": "write_failed"})
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["taken.zip"])


if __name__ == "__main__":
    unittest.main()
