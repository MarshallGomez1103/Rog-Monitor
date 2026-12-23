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
            ("run-media-secretuser-My\\x20Disk.mount: Deactivated successfully.", "…"),
            ("Unmounting var-home-secretuser-Private.mount - Private.", "Unmounting …"),
            ("Started app - /home/secretuser/My Games/a b.bin movie of ana.mkv", "Started app - …"),
            ("Running game.bin --profile holiday", "Running game.bin …"),
            ("Opened Z:\\users\\secretuser\\save.dat", "Opened …"),
            ("Launch command line: game holiday.sav", "Launch …"),
            ("login api_key=abc123 done", "login …"),
            ("Loading Documents/private/tax.pdf now", "Loading …"),
            ("Playing Videos/holiday.mkv", "Playing …"),
            ("open ./notes failed", "open …"),
            ("argv[1]=holiday", "…"),
            ("wlan0: associate with 0a:1B:2c:3d:4E:5f", "wlan0: associate with …"),
            ("SecretUser on EXAMPLE-HOST, then example-host.lan", "user on host, then host"),
            ("session of sam: same sample", "session of user: same sample"),
            ("Trying to associate with SSID 'Ana's house 5G'", "Trying to associate with SSID …"),
            ("ssid=AnaHouse freq=5180", "ssid= … freq=5180"),
            ("starting connection 'Ana house' (up)", "starting connection … (up)"),
            ("Connected to wireless network \"Ana house\".", "Connected to wireless network …."),
            ("address 192.168.1.23 and 10.0.0.1", "address … and …"),
            ("route via fe80::1c2:3ff on wlan0", "route via … on wlan0"),
            ("usb 1-2: SerialNumber: 60A44C426589", "usb 1-2: SerialNumber: …"),
        ):
            self.assertEqual(incidents._clean(line), kept)

    def test_ordinary_system_lines_stay_whole(self):
        for line in ("game.bin[4242]: segfault at 0 ip 0000000000000000 error 4",
                     "NVRM: Xid (PCI:0000:01:00): 79, GPU has fallen off the bus.",
                     "nvme0n1: I/O error, x86-64 status -5", "Process 4242 (game.bin) dumped core.",
                     "var-home.mount: Deactivated successfully.",
                     "pcieport 0000:00:1c.0: AER: 12:34:56 driver 580.65.06", "terminate called: std::bad_alloc",
                     "WARNING: CPU: 3 PID: 9 at kernel/sched/core.c:123 name+0x1/0x2", "#0 0x0 n/a (game.bin + 0x1)"):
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

    def test_a_long_list_of_libraries_does_not_push_out_the_stack_trace(self):
        text = "\n".join(["Process 42 (game) of user 1000 dumped core.", "",
                          *(f"Module lib{i}.so without build-id." for i in range(60)),
                          "Stack trace of thread 42:", "#0 frame"])
        _argv, lines = self.journal({"MESSAGE": text, "SYSLOG_IDENTIFIER": "systemd-coredump"})
        self.assertEqual([line.split(": ", 1)[1] for line in lines],
                         ["Process 42 (game) of user 1000 dumped core.", "Stack trace of thread 42:", "#0 frame"])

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
    def test_a_kept_file_that_makes_no_sense_does_not_hide_the_others(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / incidents.FOLDER
            folder.mkdir()
            for name, item in (("a", {"id": "a", "ts": 1.0}), ("b", {"id": "b", "ts": 1.0, "kind": ["x"]}),
                               ("c", {"id": "c", "ts": 1.0, "kind": "manual"})):
                (folder / f"{name}.json").write_text(json.dumps(item), encoding="utf-8")
            self.assertEqual(list(incidents._kept(Path(tmp))), ["c"])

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
