"""Why the computer had to be turned off by force (rog_monitor.last_shutdown).

Nothing real is read: the journal, the boot id and the data folder are fakes, and every host and program
name is made up.

Interface these tests rely on:

Module attributes, looked up when used (not copied into defaults), so they can be replaced:
    DATA_DIR                        Path of the app's data folder (created when missing)
    boot_id() -> str                the current boot, as /proc/sys/kernel/random/boot_id gives it (dashed)
    run_journal(argv, timeout)      -> stdout text, or None when the command failed. argv runs journalctl
                                    with "-o json" (not "-r": oldest entry first); 0 < timeout <= 60

LastShutdown(config, log=None, os_name="linux", clock=time.time)
    add(state)      one App.sample() state. At most one line each 5 s. Never raises and never waits for the
                    disk. Lines reach the disk (os.fsync or os.fdatasync) without close() being called.
    close()         waits until everything added is on disk. The object can still be used afterwards.
    check()         blocking: looks at the previous boot; the app runs it in the background. The journal is
                    read once per boot, also across restarts of the app. When the state is "forced" it
                    calls log(message, level, key, ...) (the signature of AlertEngine.log) once per object,
                    in the language config["lang"].
    report()        never blocks. {"state": "checking" | "none" | "unknown" | "forced"}
  A config without a "history" dict: nothing is written and nothing is run. history.enabled false: no new
  lines. os_name other than "linux": nothing is written or run, state "none".

The report when "forced" adds:
    id              str, the same for the same incident
    at              epoch seconds of the last thing recorded before the cut
    cause           "memory" | "heat" | "battery" | "graphics" | "kernel" | "unrecorded"
    probably        bool, True when the evidence is indirect
    program         the program that grew, or None
    ram_from, ram_to    percent when the samples show memory filling up, else None
    samples         the lines of the last minutes of that boot, oldest first

DATA_DIR/blackbox.jsonl: one JSON object per line, the last 10 minutes of each boot (bounded), with
    ts, boot, ram, swap, cpu_temp (cpu.package), gpu_temp, battery, on_ac, top (up to 3 program names)
A missing reading is null, never 0.

In the app, only the JSON stream (run_json(True)) starts it; its snapshots carry "last_shutdown".
"""

import io
import json
import os
import stat
import subprocess
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rog_monitor import app, config, history_store
from rog_monitor.alerts import AlertEngine
from rog_monitor.i18n import Translator

try:
    from rog_monitor import last_shutdown as ls
except ImportError:
    ls = None

try:
    from test_app_orchestration import AppCase
except ImportError:  # pragma: no cover - depends on how the tests are discovered
    from tests.test_app_orchestration import AppCase

TITLE = "The computer was turned off by force"
BOOT_OLD = "0f0f0f0f-1111-4222-8333-444444444444"
BOOT_A = "aaaaaaaa-1111-4222-8333-444444444444"
BOOT_B = "bbbbbbbb-1111-4222-8333-444444444444"
# The last thing recorded before the cut: 2026-12-22 20:13:05, local time.
END = time.mktime((2026, 12, 22, 20, 13, 5, 0, 0, -1))
ON = {"history": {"enabled": True}, "lang": "en"}
LANGS = ("en", "es", "fr", "it", "pt", "zh", "ja", "ko")


# --------------------------------------------------------------------------- journal entries


def entry(offset, message, ident, pid, transport="journal", uid="0"):
    return {"_us": offset, "MESSAGE": message, "SYSLOG_IDENTIFIER": ident, "_COMM": ident,
            "_PID": str(pid), "_UID": uid, "_TRANSPORT": transport, "PRIORITY": "6",
            "_HOSTNAME": "example-host"}


def kernel(offset, message):
    e = entry(offset, message, "kernel", 0, transport="kernel")
    del e["_PID"], e["_COMM"]
    return e


def cut_journal(*extra):
    """A journal that simply stops."""
    return [kernel(-3600, "usb 1-1: new high-speed USB device"),
            entry(-600, "Starting Example Service...", "systemd", 1),
            entry(-60, "Started Example Service.", "systemd", 1), *extra,
            entry(-1, "wlan0: link is up", "NetworkManager", 900)]


ORDERLY_END = [
    entry(1, "Reached target shutdown.target - System Shutdown.", "systemd", 1),
    entry(2, "Reached target final.target - Final Step.", "systemd", 1),
    entry(3, "Shutting down.", "systemd", 1),
    entry(4, "Syncing filesystems and block devices.", "systemd-shutdown", 1, transport="kernel"),
    entry(5, "Journal stopped", "systemd-journald", 700),
]


def row(ram=40, cpu=72, gpu=55, bat=80, ac=True, top=("browser", "editor", "shell"), sizes=(3000, 900, 200)):
    """One App.sample() state, with fields the black box must not keep."""
    return {
        "sys": {"ram_percent": ram, "swap_percent": 5},
        "cpu": {"package": cpu},
        "gpu": {"active": {"temp": gpu}},
        "battery": {"capacity": bat, "on_ac": ac},
        "procs_mem": [{"pid": 100 + i, "name": n, "mem_mb": m, "user": "secretuser",
                       "cmdline": f"/home/secretuser/bin/{n} --token abc"}
                      for i, (n, m) in enumerate(zip(top, sizes))],
    }


def flat(n=24, **kw):
    return [row(**kw) for _ in range(n)]


def filling():
    """The real case: RAM 40 -> 74 % in the last minute, one program growing, CPU at 72 °C."""
    grow = [row(ram=40 + round((i + 1) * 34 / 12), top=("testrunner", "browser", "editor"),
                sizes=(1000 + i * 2000, 3000, 900)) for i in range(12)]
    return flat(48) + grow


class Base(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(ls, "rog_monitor.last_shutdown is missing")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name) / "share" / "rog-monitor"
        self.box = self.dir / "blackbox.jsonl"
        self.now = END
        self.boot = BOOT_A
        self.entries = cut_journal()
        self.journal_boot = BOOT_A
        self.calls = []
        self.events = []
        for p in (mock.patch.object(ls, "DATA_DIR", self.dir),
                  mock.patch.object(ls, "boot_id", lambda: self.boot),
                  mock.patch.object(ls, "run_journal", self.journal)):
            p.start()
            self.addCleanup(p.stop)

    def journal(self, argv, timeout):
        self.calls.append((list(argv), timeout))
        us = int(END * 1e6)
        boot = self.journal_boot.replace("-", "")
        if "--list-boots" in argv:
            return json.dumps([{"index": -1, "boot_id": boot, "first_entry": us - 10 ** 10, "last_entry": us},
                               {"index": 0, "boot_id": self.boot.replace("-", ""), "first_entry": us,
                                "last_entry": us}])
        out = []
        for e in self.entries:
            e = dict(e, _BOOT_ID=boot)
            e["__REALTIME_TIMESTAMP"] = str(us + int(e.pop("_us") * 1e6))
            out.append(json.dumps(e) + "\n")
        return "".join(out)

    def log(self, message, level="info", key="info", **_ctx):
        self.events.append((level, message, key))

    def make(self, boot, cfg=ON, os_name="linux"):
        self.boot = boot
        return ls.LastShutdown(cfg, log=self.log, os_name=os_name, clock=lambda: self.now)

    def session(self, boot, rows, end=END, cfg=ON):
        """A run of the app: one state every 5 s, the last one at `end`."""
        rec = self.make(boot, cfg)
        for i, state in enumerate(rows):
            self.now = end - 5 * (len(rows) - 1 - i)
            rec.add(state)
        rec.close()
        return rec

    def diagnose(self, rows=None, entries=None, boot=BOOT_B, later=900, **kw):
        """Record `rows` in boot A, start boot B `later` seconds after the cut and check it."""
        if rows is not None:
            self.session(BOOT_A, rows)
        if entries is not None:
            self.entries = entries
        rec = self.make(boot, **kw)
        self.now = END + later
        rec.check()
        return rec.report()

    def lines(self):
        if not self.box.exists():
            return []
        return [json.loads(line) for line in self.box.read_text(encoding="utf-8").splitlines()]

    def forget(self):
        """Start the next case from an empty data folder."""
        for path in (self.dir.iterdir() if self.dir.exists() else ()):
            path.unlink()
        self.entries, self.journal_boot, self.now = cut_journal(), BOOT_A, END
        self.calls.clear()
        self.events.clear()


class Diagnosis(Base):
    def test_memory_filling_up_is_found_and_listed_once(self):
        report = self.diagnose(filling())
        self.assertEqual((report["state"], report["cause"], report["probably"]), ("forced", "memory", True))
        self.assertEqual((report["ram_from"], report["ram_to"], report["program"]), (40, 74, "testrunner"))
        self.assertAlmostEqual(report["at"], END, delta=5)  # the incident, not now
        self.assertEqual((report["samples"][-1]["ram"], report["samples"][-1]["cpu_temp"]), (74, 72))
        self.assertIsInstance(report["id"], str)
        argv, timeout = self.calls[-1]
        self.assertIn("json", " ".join(argv))
        self.assertTrue(0 < timeout <= 60)
        ((_level, message, _key),) = self.events
        self.assertIn(TITLE, message)
        self.assertRegex(message, r"20:13|8:13")
        self.assertIn("22", message)
        self.assertIn("memory", message.lower())
        messages = {message}
        for lang in LANGS[1:]:
            self.events.clear()
            self.make(BOOT_B, cfg=dict(ON, lang=lang)).check()
            messages.add(self.events[-1][1])
        self.assertEqual(len(messages), len(LANGS))

    def test_only_systemd_itself_proves_an_orderly_end(self):
        report = self.diagnose(filling(), entries=cut_journal() + ORDERLY_END)
        self.assertEqual(report["state"], "none")
        self.assertEqual(self.events, [])
        self.forget()
        impostors = [
            entry(1, "Shutting down.", "exampled", 4321, uid="1000"),
            entry(2, "Reached target shutdown.target - System Shutdown.", "exampled", 4321, uid="1000"),
            # the user's own systemd reaches its shutdown target at every logout
            entry(3, "Reached target shutdown.target - Shutdown.", "systemd", 1500, uid="1000"),
        ]
        self.assertEqual(self.diagnose(filling(), entries=cut_journal() + impostors)["state"], "forced")

    def test_a_journal_that_cannot_be_read_is_never_called_forced(self):
        def fails(error):
            def run(argv, timeout):
                raise error
            return run

        only_the_user = [entry(-5, "Started app.", "exampled", 4321, uid="1000")]
        cases = {
            "failed": lambda argv, timeout: None,
            "empty": lambda argv, timeout: "",
            "no journalctl": fails(FileNotFoundError("journalctl")),
            "hung": fails(subprocess.TimeoutExpired("journalctl", 30)),
            "only the user's own entries": None,
        }
        for name, run in cases.items():
            with self.subTest(name):
                self.forget()
                self.session(BOOT_A, filling())
                if run is None:
                    self.entries = only_the_user
                with mock.patch.object(ls, "run_journal", run or self.journal):
                    rec = self.make(BOOT_B)
                    self.assertEqual(rec.report(), {"state": "checking"})
                    rec.check()
                self.assertEqual(rec.report(), {"state": "unknown"})
                self.assertEqual(self.events, [])

    def test_only_the_last_minutes_of_the_previous_boot_explain_it(self):
        # an older boot filled its memory; the one that was cut left no line
        self.session(BOOT_OLD, filling(), end=END - 7200)
        report = self.diagnose()
        self.assertEqual((report["cause"], report["samples"]), ("unrecorded", []))
        # the app was closed half an hour before the computer froze
        self.forget()
        self.session(BOOT_A, filling(), end=END - 1800)
        report = self.diagnose()
        self.assertEqual(report["cause"], "unrecorded")
        self.assertAlmostEqual(report["at"], END, delta=5)
        # the new boot records before the check ends, an hour after the cut; the cut left half a line
        self.forget()
        self.session(BOOT_A, filling())
        with self.box.open("a", encoding="utf-8") as fh:
            fh.write('{"ts": 17')
        rec = self.make(BOOT_B)
        for i in range(5):
            self.now = END + 3600 + 5 * i
            rec.add(row())
        rec.close()
        rec.check()
        report = rec.report()
        self.assertEqual((report["cause"], report["program"]), ("memory", "testrunner"))

    def test_the_signal_nearest_to_the_cut_names_the_cause(self):
        throttled = "CPU3: Core temperature above threshold, cpu clock throttled (total events = 12)"
        xid = "NVRM: Xid (PCI:0000:01:00): 79, pid=1234, GPU has fallen off the bus."
        hot = flat() + [row(cpu=80 + 3 * i) for i in range(8)]
        full_then_flat = flat(12) + [row(ram=40 + 3 * i) for i in range(12)] + flat(12, ram=74)
        cases = [
            ("memory", flat(), kernel(-4, "Out of memory: Killed process 4321 (testrunner) total-vm:900kB")),
            ("memory", filling(), kernel(-480, xid)),
            ("graphics", full_then_flat, kernel(-3, xid)),
            ("graphics", flat(), kernel(-3, "amdgpu 0000:03:00.0: amdgpu: GPU reset begin!")),
            ("kernel", flat(12, cpu=99) + flat(72), kernel(-2, "Kernel panic - not syncing: Fatal exception")),
            ("kernel", flat(), kernel(-2, "BUG: unable to handle page fault for address: ffffc90000000000")),
            ("heat", hot, kernel(-480, throttled)),
            ("battery", flat(12, bat=9, ac=False) + [row(bat=b, ac=False) for b in (4, 3, 3, 2, 2, 1, 1, 1)], None),
        ]
        for cause, rows, line in cases:
            with self.subTest(cause=cause, line=line and line["MESSAGE"]):
                self.forget()
                entries = cut_journal(line) if line else cut_journal()
                entries.sort(key=lambda e: e["_us"])
                report = self.diagnose(rows, entries=entries)
                self.assertEqual((report["state"], report["cause"]), ("forced", cause))
                if line and "Kernel panic" in line["MESSAGE"]:
                    self.assertIs(report["probably"], False)  # the kernel said so itself

    def test_without_evidence_the_cause_is_not_recorded(self):
        throttled = "CPU3: Core temperature above threshold, cpu clock throttled (total events = 12)"
        cases = {
            "normal readings": (flat(), None),
            "an ordinary throttle line": (flat(), kernel(-5, throttled)),
            "one video memory fault": (flat(), kernel(-5, "amdgpu: [gfxhub0] no-retry page fault (VM_FAULT)")),
            "a machine check": (flat(), kernel(-5, "mce: [Hardware Error]: Machine check events logged")),
            "a driver fault half an hour before": (flat(), kernel(-1800, "NVRM: Xid (PCI:0000:01:00): 79")),
            "memory that filled and emptied long before": (flat(12, ram=90) + flat(96), None),
            "low battery on the charger": (flat(bat=2, ac=True), None),
            "nothing readable": (flat(ram=None, cpu=None, gpu=None, bat=None, ac=None), None),
        }
        for name, (rows, line) in cases.items():
            with self.subTest(name):
                self.forget()
                entries = cut_journal(line) if line else cut_journal()
                entries.sort(key=lambda e: e["_us"])
                report = self.diagnose(rows, entries=entries)
                self.assertEqual((report["state"], report["cause"]), ("forced", "unrecorded"))
                last = report["samples"][-1]
                if name == "nothing readable":
                    self.assertEqual([last[k] for k in ("ram", "cpu_temp", "gpu_temp", "battery")], [None] * 4)
                else:
                    self.assertEqual(last["cpu_temp"], 72)  # what was normal is kept to be shown
                self.assertIn("The cause was not recorded", self.events[-1][1])

    def test_the_journal_is_read_once_per_boot_and_only_on_linux(self):
        first = self.diagnose(filling())
        reads = len(self.calls)
        self.events.clear()
        again = self.make(BOOT_B)  # the app restarts in the same boot
        again.check()
        self.assertEqual((again.report(), len(self.calls)), (first, reads))
        self.assertEqual(len(self.events), 1)  # its new event list gets it, once
        self.journal_boot, self.entries = BOOT_B, cut_journal() + ORDERLY_END
        self.events.clear()
        after = self.make("cccccccc-1111-4222-8333-444444444444")  # the next boot ended well
        after.check()
        self.assertEqual((after.report(), self.events), ({"state": "none"}, []))
        self.forget()
        self.session(BOOT_B, flat())
        self.journal_boot = BOOT_B
        other = self.make("cccccccc-1111-4222-8333-444444444444")  # or it was cut too: another incident
        other.check()
        self.assertNotEqual(other.report()["id"], first["id"])
        for os_name in ("windows", "macos"):
            with self.subTest(os_name):
                self.forget()
                rec = self.make(BOOT_A, os_name=os_name)
                rec.add(row())
                rec.check()
                rec.close()
                self.assertEqual(rec.report(), {"state": "none"})
                self.assertEqual((self.calls, self.lines(), self.events), ([], [], []))


class BlackBox(Base):
    def test_one_small_private_line_every_five_seconds_for_ten_minutes(self):
        previous = os.umask(0)
        self.addCleanup(os.umask, previous)
        rec = self.make(BOOT_A)
        for i in range(60):
            self.now = END + i
            rec.add(row())
        rec.close()
        self.assertIn(len(self.lines()), (12, 13))
        line = self.lines()[0]
        self.assertEqual({k: line[k] for k in ("boot", "ram", "swap", "cpu_temp", "gpu_temp", "battery", "on_ac")},
                         {"boot": BOOT_A, "ram": 40, "swap": 5, "cpu_temp": 72, "gpu_temp": 55, "battery": 80,
                          "on_ac": True})
        self.assertEqual((line["ts"], line["top"]), (END, ["browser", "editor", "shell"]))
        for i in range(60, 3 * 3600, 5):
            self.now = END + i
            rec.add(row(top=("browser", "editor", "shell", "fourth"), sizes=(4, 3, 2, 1)))
        rec.close()
        kept = self.lines()  # older lines may stay until the file is next compacted, never for long
        self.assertGreaterEqual(len([k for k in kept if self.now - k["ts"] <= 600]), 115)
        self.assertLessEqual(len(kept), 245)
        self.assertLessEqual(self.now - kept[0]["ts"], 1220)
        self.assertLess(self.box.stat().st_size, 64 * 1024)
        self.assertEqual({len(k["top"]) for k in kept}, {3})
        text = self.box.read_text(encoding="utf-8")
        for private in ("secretuser", "/home/", "--token"):
            self.assertNotIn(private, text)
        if os.name == "posix":
            for path in (f for f in self.dir.iterdir() if f.is_file()):
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, path.name)

    def test_history_off_keeps_nothing_more(self):
        self.session(BOOT_A, flat(3))
        before = len(self.lines())
        self.assertEqual(before, 3)
        self.session(BOOT_A, flat(6), end=END + 120, cfg={"history": {"enabled": False}, "lang": "en"})
        self.assertLessEqual(len(self.lines()), before)
        self.forget()
        self.session(BOOT_A, flat(3), cfg={"lang": "en"})  # no history settings at all
        self.assertEqual(self.lines(), [])

    def test_it_reaches_the_disk_without_slowing_a_reading_or_raising(self):
        release, synced = threading.Event(), []
        self.addCleanup(release.set)

        def slow_sync(_fd):
            synced.append(1)
            release.wait(10)

        with mock.patch.object(os, "fsync", slow_sync), mock.patch.object(os, "fdatasync", slow_sync, create=True):
            rec = self.make(BOOT_A)
            reading = threading.Thread(target=rec.add, args=(row(),), daemon=True)
            reading.start()
            reading.join(2)
            self.assertFalse(reading.is_alive(), "add() waited for the disk")
            deadline = time.monotonic() + 3
            while not synced and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue(synced, "nothing was flushed to disk")
            release.set()
            deadline = time.monotonic() + 3
            while not self.lines() and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(len(self.lines()), 1)  # there without close(): a power cut keeps it
            rec.close()
        blocked = Path(self.tmp.name) / "a-file"
        blocked.write_text("x", encoding="utf-8")
        with mock.patch.object(ls, "DATA_DIR", blocked):
            rec = self.make(BOOT_A)
            for state in (None, {}, {"sys": "?", "cpu": [], "procs_mem": [None, 3]}, row()):
                self.now += 5
                rec.add(state)
            rec.check()
            rec.close()
            self.assertIn(rec.report()["state"], ("none", "unknown", "forced"))


class InTheApp(AppCase):
    def setUp(self):
        self.assertIsNotNone(ls, "rog_monitor.last_shutdown is missing")
        super().setUp()
        share = Path(self.tmp.name) / "share" / "rog-monitor"
        self.box = share / "blackbox.jsonl"
        self.boot, self.release, self.calls = BOOT_A, threading.Event(), []
        self.addCleanup(self.release.set)
        for p in (mock.patch.object(ls, "DATA_DIR", share),
                  mock.patch.object(ls, "boot_id", lambda: self.boot),
                  mock.patch.object(ls, "run_journal", self.journal),
                  mock.patch.object(app, "_os_name", return_value="linux"),
                  mock.patch.object(history_store, "DATA_DIR", share)):
            p.start()
            self.addCleanup(p.stop)
        over = {"history": {"enabled": True, "retention_days": 7}, "notifications": False,
                "alerts": dict(config.DEFAULTS["alerts"])}
        self.app = self.make_app(**over)
        self.app.alerts = AlertEngine(self.app.config, Translator("en"))
        self.clock.max_sleeps = 10 ** 6

    def journal(self, argv, timeout):
        self.calls.append(argv)
        self.release.wait(5)
        boot = BOOT_A.replace("-", "")
        if "--list-boots" in argv:
            us = int(END * 1e6)
            return json.dumps([{"index": -1, "boot_id": boot, "first_entry": us - 10 ** 10, "last_entry": us},
                               {"index": 0, "boot_id": BOOT_B.replace("-", ""), "first_entry": us, "last_entry": us}])
        return "".join(json.dumps(dict(
            e, _BOOT_ID=boot, __REALTIME_TIMESTAMP=str(int((END + e["_us"]) * 1e6)))) + "\n"
            for e in cut_journal())

    def stream(self, enough):
        seen, real, deadline = [], self.app.snapshot_json, time.monotonic() + 8

        def snapshot():
            line = real()
            seen.append(json.loads(line))
            if enough(seen) or time.monotonic() > deadline:
                raise KeyboardInterrupt
            time.sleep(0.01)
            return line

        self.app.snapshot_json = snapshot
        with redirect_stdout(io.StringIO()):
            self.app.run_json(True)
        return seen

    def test_the_stream_checks_in_the_background_and_lists_the_event_once(self):
        now = [END]
        before = ls.LastShutdown(ON, clock=lambda: now[0])
        for i, state in enumerate(filling()):
            now[0] = END - 5 * (len(filling()) - 1 - i)
            before.add(state)
        before.close()
        self.boot = BOOT_B

        def forced(seen):
            if len(seen) == 3:  # the journal is still being read while snapshots go out
                self.release.set()
            return len([s for s in seen if s["last_shutdown"]["state"] == "forced"]) >= 3

        seen = self.stream(forced)
        self.assertEqual(seen[0]["last_shutdown"], {"state": "checking"})
        self.assertEqual(seen[-1]["last_shutdown"]["cause"], "memory")
        self.assertEqual(len([e for e in seen[-1]["events"] if TITLE in e[2]]), 1)
        deadline = time.monotonic() + 3
        while BOOT_B not in self.box.read_text(encoding="utf-8") and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIn(BOOT_B, self.box.read_text(encoding="utf-8"), "the stream did not record")

    def test_one_shot_json_and_other_systems_start_nothing(self):
        self.release.set()
        with redirect_stdout(io.StringIO()):
            self.app.run_json(False)
        with mock.patch.object(app, "_os_name", return_value="windows"):
            seen = self.stream(lambda s: len(s) >= 3)
        self.assertIn(seen[-1].get("last_shutdown"), (None, {"state": "none"}))
        self.assertEqual((self.calls, self.box.exists()), ([], False))


if __name__ == "__main__":
    unittest.main()
