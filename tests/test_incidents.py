"""The incidents behind the Events page: forced power-offs, program crashes and minutes kept on demand.

Nothing real is read: the journal, coredumpctl, the boot id, the user, the host and the data folder are
fakes, and every name is made up.

Interface these tests rely on:

rog_monitor.incidents
    DATA_DIR    Path of the app's data folder (created when missing), looked up when used. The black box
                stays in rog_monitor.last_shutdown.DATA_DIR, which is the same folder.
    WATCH_S     seconds between two looks for new crashes while the JSON stream runs, looked up when used.
                The first look is made as soon as the stream starts, never on the reading thread; the looks
                stop when the stream ends.
    main(argv)  one command, one JSON reply printed on stdout, returns 0 (or None):
                    list | collect | log --id ID | preview --id ID | export --id ID --out PATH
    External commands are run with subprocess.run and an argument list (coredumpctl with --json=short);
    journalctl may also go through rog_monitor.last_shutdown.run_journal.
    The user and host names to remove come from getpass.getuser(), socket.gethostname() and HOME.

The black box reads gpu.active.temp, gpu.active.power (W), gpu.active.vram_used (MiB) and
sys.ram_used_gb (GiB) from the state it is given.

Replies
    list     {"ok", "incidents": [newest first, at most 50], "partial": [what could not be read]}
             incident: id (text), kind "shutdown" | "app_crash" | "manual", ts (epoch s), program or null,
             reason (stable code; for a shutdown, the cause last_shutdown found), reason_text,
             confidence "certain" | "probable" | "unknown", saved (bool),
             samples [{t (seconds before the moment, <= 0), cpu_temp, gpu_temp, gpu_power, ram_gib,
             vram_gib}], oldest first, the last 5 minutes; a missing reading is null, never 0
    collect  {"ok": true, ...}: keeps the last 5 minutes as an incident of kind "manual"
    log      {"ok", "lines": [text]}
    preview  {"ok", "files": [{"name", "bytes", "what"}]}: exactly what export writes; writes no zip
    export   {"ok": true, "path_name": file name of --out}; --out is a zip
    An id that is not in the list: {"ok": false, ...}
    An export that cannot be written: {"ok": false, "code": text}, with no folder in the reply
    Every file the app keeps in its data folder is private (0600).
"""

import getpass
import io
import json
import os
import socket
import subprocess
import sys
import threading
import time
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rog_monitor import app, config, history_store
from rog_monitor import last_shutdown as ls
from rog_monitor.alerts import AlertEngine
from rog_monitor.i18n import Translator

try:
    from rog_monitor import incidents
except ImportError:
    incidents = None

try:
    from test_app_orchestration import AppCase
    from test_last_shutdown import ON, ORDERLY_END, cut_journal, entry, kernel, row
except ImportError:  # pragma: no cover - depends on how the tests are discovered
    from tests.test_app_orchestration import AppCase
    from tests.test_last_shutdown import ON, ORDERLY_END, cut_journal, entry, kernel, row

BOOT_OLD = "0f0f0f0f-1111-4222-8333-444444444444"
BOOT_A = "aaaaaaaa-1111-4222-8333-444444444444"
BOOT_B = "bbbbbbbb-1111-4222-8333-444444444444"
BOOT_C = "cccccccc-1111-4222-8333-444444444444"
PRIVATE = ("secretuser", "example-host", "/home/", "--token", "abc123")
SAMPLE_KEYS = {"t", "cpu_temp", "gpu_temp", "gpu_power", "ram_gib", "vram_gib"}


def reading(ram=40, gpu_awake=True, **kw):
    """One App.sample() state; a sleeping graphics card has no values at all."""
    state = row(ram=ram, **kw)
    state["sys"]["ram_used_gb"] = ram / 2
    state["gpu"] = ({"active": {"temp": 55, "power": 80.5, "vram_used": 6144.0, "vram_total": 8188.0}}
                    if gpu_awake else {"active": None, "dgpu": {"kind": "dedicated", "state": "suspended"}})
    return state


def filling():
    """Five minutes that end with the memory going from 40 to 74 % and one program growing."""
    grow = [reading(ram=40 + round((i + 1) * 34 / 12), top=("testrunner", "browser", "editor"),
                    sizes=(1000 + i * 2000, 3000, 900)) for i in range(12)]
    return [reading() for _ in range(48)] + grow


def dump(at, exe="/home/secretuser/Games/game.bin", uid=None):
    """A row of `coredumpctl list --json=short`."""
    return {"time": int(at * 1e6), "pid": 4242, "uid": os.getuid() if uid is None else uid, "gid": 1000,
            "sig": 11, "corefile": "present", "exe": exe, "size": None}


@unittest.skipUnless(sys.platform == "linux", "the journal and coredumpctl are Linux's")
class Base(AppCase):
    def setUp(self):
        self.assertIsNotNone(incidents, "rog_monitor.incidents is missing")
        super().setUp()
        self.share = Path(self.tmp.name) / "share" / "rog-monitor"
        self.box = self.share / "blackbox.jsonl"
        self.end = float(int(time.time())) - 30  # the last thing recorded before the moment
        self.boot = BOOT_A
        self.journal_boot, self.journal_entries, self.journal_ok = BOOT_A, cut_journal(), True
        self.dumps, self.core_error, self.commands = [], None, []
        for p in (mock.patch.object(incidents, "DATA_DIR", self.share),
                  mock.patch.object(incidents, "WATCH_S", 0),
                  mock.patch.object(ls, "DATA_DIR", self.share),
                  mock.patch.object(history_store, "DATA_DIR", self.share),
                  mock.patch.object(ls, "boot_id", lambda: self.boot),
                  mock.patch.object(ls, "run_journal", lambda argv, timeout: self.journal(argv)),
                  mock.patch.object(subprocess, "run", self.run_command),
                  mock.patch.object(subprocess, "Popen", side_effect=OSError("no real processes")),
                  mock.patch.object(getpass, "getuser", lambda: "secretuser"),
                  mock.patch.object(socket, "gethostname", lambda: "example-host"),
                  mock.patch.object(app, "_os_name", return_value="linux"),
                  mock.patch.dict(os.environ, {"USER": "secretuser", "LOGNAME": "secretuser",
                                               "HOME": "/home/secretuser"})):
            p.start()
            self.addCleanup(p.stop)
        self.app = self.make_app(history={"enabled": True, "retention_days": 7}, notifications=False,
                                 alerts=dict(config.DEFAULTS["alerts"]))
        self.app.alerts = AlertEngine(self.app.config, Translator("en"))
        self.snapshot = self.app.snapshot_json
        self.clock.max_sleeps = 10 ** 6
        self.threads = set(threading.enumerate())
        self.addCleanup(self.settle)  # runs first: nothing is left working once the fakes are gone

    def settle(self):
        for thread in threading.enumerate():
            if thread not in self.threads:
                thread.join(3)

    # ------------------------------------------------------------------ fakes

    def journal(self, argv):
        if not self.journal_ok:
            return None
        boot = self.journal_boot.replace("-", "")
        us = int(self.end * 1e6)
        if "--list-boots" in argv:
            return json.dumps([{"index": -1, "boot_id": boot, "first_entry": us - 10 ** 10, "last_entry": us}])
        out = []
        for e in self.journal_entries:
            e = dict(e)
            at = self.end + e.pop("_us")
            if any("json" in a for a in argv):
                out.append(json.dumps(dict(e, _BOOT_ID=boot, __REALTIME_TIMESTAMP=str(int(at * 1e6)))))
            elif "cat" in argv or "--output=cat" in argv:
                out.append(e["MESSAGE"])
            else:
                out.append(f"{time.strftime('%b %d %H:%M:%S', time.localtime(at))} example-host "
                           f"{e['SYSLOG_IDENTIFIER']}[{e.get('_PID', 0)}]: {e['MESSAGE']}")
        return "".join(line + "\n" for line in out)

    def run_command(self, argv, *_args, **kw):
        self.commands.append((argv, kw))
        words = [argv] if isinstance(argv, str) else [str(a) for a in argv]
        code, out, err = 1, "", ""
        if any(w.endswith("coredumpctl") for w in words):
            if self.core_error:
                raise self.core_error
            if self.dumps:
                code, out = 0, json.dumps(self.dumps)
            else:
                err = "No coredumps found.\n"
        elif any(w.endswith("journalctl") for w in words):
            text = self.journal(words)
            if text is not None:
                code, out = 0, text
        if not (kw.get("text") or kw.get("encoding") or kw.get("universal_newlines")):
            out, err = out.encode(), err.encode()
        if kw.get("check") and code:
            raise subprocess.CalledProcessError(code, argv, out, err)
        return subprocess.CompletedProcess(argv, code, out, err)

    def looks(self):
        return sum("coredumpctl" in str(argv) for argv, _kw in list(self.commands))

    # ------------------------------------------------------------------ what a user does

    def record(self, rows, end=None):
        """The app was running: one reading every 5 s, the last one at `end`."""
        end = self.end if end is None else end
        now = [end]
        box = ls.LastShutdown(ON, clock=lambda: now[0])
        for i, state in enumerate(rows):
            now[0] = end - 5 * (len(rows) - 1 - i)
            box.add(state)
        box.close()

    def run_app(self, boot, until):
        """Run the JSON stream in that boot until `until(snapshots)`."""
        self.boot = boot
        seen, deadline = [], time.monotonic() + 8

        def snapshot():
            line = self.snapshot()
            seen.append(json.loads(line))
            if until(seen) or time.monotonic() > deadline:
                raise KeyboardInterrupt
            time.sleep(0.01)
            return line

        self.app.snapshot_json = snapshot
        with redirect_stdout(io.StringIO()):
            self.app.run_json(True)
        self.settle()

    def run_until_checked(self, boot, state):
        self.run_app(boot, lambda seen: len(seen) >= 3 and seen[-1]["last_shutdown"]["state"] == state)

    def cli(self, *args):
        out = io.StringIO()
        with redirect_stdout(out):
            code = incidents.main(list(args))
        self.assertIn(code, (0, None))
        return json.loads(out.getvalue())

    def listed(self):
        reply = self.cli("list")
        self.assertIs(reply["ok"], True)
        return reply["incidents"]

    def assert_clean(self, text):
        for private in PRIVATE:
            self.assertNotIn(private, text)


class ForcedPowerOff(Base):
    def test_it_is_an_incident_with_its_last_five_minutes_and_is_still_there_the_next_day(self):
        self.record(filling())
        self.run_until_checked(BOOT_B, "forced")
        (item,) = self.listed()
        self.assertEqual((item["kind"], item["program"], item["reason"], item["confidence"]),
                         ("shutdown", "testrunner", "memory", "probable"))
        self.assertIsInstance(item["id"], str)
        self.assertIsInstance(item["reason_text"], str)
        self.assertIsInstance(item["saved"], bool)
        self.assertAlmostEqual(item["ts"], self.end, delta=5)
        samples = item["samples"]
        self.assertEqual({frozenset(s) for s in samples}, {frozenset(SAMPLE_KEYS)})
        moments = [s["t"] for s in samples]
        self.assertEqual(moments, sorted(moments))
        self.assertTrue(-301 <= moments[0] <= -280 and -5 <= moments[-1] <= 0, moments)
        last = samples[-1]
        self.assertEqual((last["cpu_temp"], last["gpu_temp"], last["gpu_power"]), (72, 55, 80.5))
        self.assertAlmostEqual(last["ram_gib"], 37.0, places=1)
        self.assertAlmostEqual(last["vram_gib"], 6.0, places=1)
        self.assert_clean(json.dumps(item))
        # the next boot follows an orderly shutdown: nothing new, and the old incident stays
        self.journal_boot, self.journal_entries = BOOT_B, cut_journal() + ORDERLY_END
        self.run_until_checked(BOOT_C, "none")
        self.assertEqual([i["id"] for i in self.listed()], [item["id"]])

    def test_a_sleeping_graphics_card_gives_no_values_and_is_not_woken(self):
        self.record([reading(gpu_awake=False) for _ in range(12)])
        self.run_until_checked(BOOT_B, "forced")
        (item,) = self.listed()
        self.assertEqual((item["kind"], item["program"], item["confidence"]), ("shutdown", None, "unknown"))
        self.assertTrue(item["samples"])
        for sample in item["samples"]:
            self.assertEqual((sample["gpu_temp"], sample["gpu_power"], sample["vram_gib"]), (None, None, None))
            self.assertEqual(sample["ram_gib"], 20.0)
        self.assertEqual([argv for argv, _kw in self.commands if "nvidia" in str(argv)], [])


class ProgramCrashes(Base):
    def test_the_users_crashes_are_listed_newest_first_with_the_minutes_that_were_recorded(self):
        self.record([reading() for _ in range(60)])
        older = [dump(self.end - 3600 * (61 - i), exe=f"/usr/bin/tool{i}") for i in range(60)]
        other = dump(self.end - 900, exe="/usr/bin/otherprog", uid=os.getuid() + 1)
        self.dumps = older + [other, dump(self.end - 10)]
        reply = self.cli("list")
        self.assertEqual((reply["ok"], reply["partial"], len(reply["incidents"])), (True, [], 50))
        items = reply["incidents"]
        self.assertEqual([i["ts"] for i in items], sorted((i["ts"] for i in items), reverse=True))
        first = items[0]
        self.assertEqual((first["kind"], first["program"], first["reason_text"]), ("app_crash", "game.bin", "SIGSEGV"))
        self.assertTrue(isinstance(first["reason"], str) and first["reason"])
        self.assertIn(first["confidence"], ("certain", "probable", "unknown"))
        self.assertIsInstance(first["saved"], bool)
        self.assertAlmostEqual(first["ts"], self.end - 10, delta=1)
        self.assertTrue(first["samples"])
        self.assertTrue(all(-301 <= s["t"] <= 0 for s in first["samples"]))
        self.assertEqual((first["samples"][-1]["gpu_temp"], first["samples"][-1]["gpu_power"]), (55, 80.5))
        self.assertEqual(items[-1]["samples"], [])  # nothing was recorded then, so nothing is drawn
        self.assertNotIn("otherprog", [i["program"] for i in items])
        ids = [i["id"] for i in items]
        self.assertEqual(len(set(ids)), 50)
        self.assertFalse([i for i in ids if "/" in i])
        self.assertEqual([i["id"] for i in self.listed()], ids)
        self.assert_clean(json.dumps(reply))
        for argv, kw in (c for c in self.commands if "coredumpctl" in str(c[0])):
            self.assertIsInstance(argv, list)
            self.assertFalse(kw.get("shell"))
            self.assertIn("--json=short", argv)
            self.assertGreater(kw.get("timeout") or 0, 0)

    def test_what_cannot_be_read_is_said_and_is_not_an_empty_history(self):
        for error in (FileNotFoundError("coredumpctl"), subprocess.TimeoutExpired("coredumpctl", 5)):
            self.core_error = error
            reply = self.cli("list")
            self.assertEqual((reply["ok"], reply["incidents"]), (True, []))
            self.assertTrue(reply["partial"], f"nothing says that {type(error).__name__} happened")
        self.core_error = None
        reply = self.cli("list")  # "No coredumps found." ends with an error code and is not a failure
        self.assertEqual((reply["ok"], reply["incidents"], reply["partial"]), (True, [], []))
        self.journal_ok = False  # "cannot tell" how the computer was turned off is never an incident
        self.run_until_checked(BOOT_B, "unknown")
        self.assertEqual(self.listed(), [])

    def test_a_crash_while_the_app_runs_keeps_its_graphs_after_the_black_box_moves_on(self):
        self.journal_boot, self.journal_entries = BOOT_OLD, cut_journal() + ORDERLY_END
        self.record([reading() for _ in range(60)])
        appeared = []

        def crash_then_wait(seen):
            if len(seen) == 3:
                self.dumps = [dump(self.end - 10)]
                appeared.append(self.looks())
            return bool(appeared) and self.looks() >= appeared[0] + 2

        self.run_app(BOOT_A, crash_then_wait)  # the Events page is never opened meanwhile
        self.box.unlink()  # much later: those minutes are no longer in the black box
        (item,) = self.listed()
        self.assertTrue(item["samples"], "the minutes before the crash were lost")
        self.assertEqual(item["samples"][-1]["gpu_power"], 80.5)


class CollectLogAndExport(Base):
    def test_collect_keeps_the_last_five_minutes_now(self):
        self.addCleanup(os.umask, os.umask(0))
        self.record([reading() for _ in range(120)], end=time.time() - 1)
        self.assertIs(self.cli("collect")["ok"], True)
        for kept in (f for f in self.share.rglob("*") if f.is_file()):
            self.assertEqual(kept.stat().st_mode & 0o777, 0o600, kept.name)
        self.box.unlink()
        (item,) = self.listed()
        self.assertEqual((item["kind"], item["saved"]), ("manual", True))
        self.assertAlmostEqual(item["ts"], time.time(), delta=10)
        moments = [s["t"] for s in item["samples"]]
        self.assertTrue(moments and -301 <= moments[0] and moments[-1] <= 0, moments)
        self.assertGreater(moments[-1] - moments[0], 250)

    def crash(self):
        self.record([reading() for _ in range(60)])
        self.journal_entries = cut_journal(
            entry(-30, "Started app.scope - /home/secretuser/Games/game.bin --token abc123 "
                       "for secretuser on example-host", "systemd", 1),
            entry(-25, "Opened /var/home/secretuser/notes.txt", "game.bin", 4242, uid="1000"),
            kernel(-10, "game.bin[4242]: segfault at 0 ip 0000000000000000 error 4"))
        self.dumps = [dump(self.end - 10)]
        return self.listed()[0]["id"]

    def test_the_log_and_the_zip_show_no_private_text_and_the_preview_matches_the_zip(self):
        ident = self.crash()
        log = self.cli("log", "--id", ident)
        self.assertIs(log["ok"], True)
        self.assertIn("segfault at 0", "\n".join(log["lines"]))
        self.assert_clean("\n".join(log["lines"]))
        preview = self.cli("preview", "--id", ident)
        self.assertIs(preview["ok"], True)
        self.assertTrue(preview["files"])
        for item in preview["files"]:
            self.assertTrue(item["name"] and item["what"], item)
        self.assertEqual(list(Path(self.tmp.name).rglob("*.zip")), [])
        out = Path(self.tmp.name) / "picked.zip"
        reply = self.cli("export", "--id", ident, "--out", str(out))
        self.assertEqual((reply["ok"], reply["path_name"]), (True, "picked.zip"))
        self.assertNotIn(self.tmp.name, json.dumps(reply))
        with zipfile.ZipFile(out) as bundle:
            sizes = {i.filename: i.file_size for i in bundle.infolist()}
            text = "\n".join(bundle.read(name).decode("utf-8") for name in sizes)
        self.assertEqual(sizes, {f["name"]: f["bytes"] for f in preview["files"]})
        self.assertIn("80.5", text)  # the readings
        self.assertIn("segfault at 0", text)  # the log
        self.assert_clean(text + " ".join(sizes))
        failed = self.cli("export", "--id", ident, "--out", str(Path(self.tmp.name) / "no-such-folder" / "a.zip"))
        self.assertIs(failed["ok"], False)
        self.assertTrue(isinstance(failed["code"], str) and failed["code"])
        self.assertNotIn(self.tmp.name, json.dumps(failed))

    def test_an_id_that_is_not_in_the_list_opens_and_writes_nothing(self):
        ident = self.crash()
        out = Path(self.tmp.name) / "picked.zip"
        for bad in ("nope", "", "../../../etc/passwd", "/etc/passwd", ident + "/.."):
            for args in (("log",), ("preview",), ("export", "--out", str(out))):
                reply = self.cli(args[0], "--id", bad, *args[1:])
                self.assertIs(reply["ok"], False, (args[0], bad))
                self.assertFalse(reply.get("lines") or reply.get("files"))
        self.assertFalse(out.exists())
        self.assertNotIn("/etc/passwd", str([argv for argv, _kw in self.commands]))


if __name__ == "__main__":
    unittest.main()
