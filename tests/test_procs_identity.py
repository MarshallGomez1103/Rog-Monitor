"""Process identity in ProcReader rows: ppid, uid, user, state, starttime, rss_bytes.

Interface these tests rely on:

- every row of ``read()`` carries the six keys, in the live list (top 25) and in the full list
  (``include_idle=True``, what ``--procs-all`` prints);
- ``ppid``, ``state`` (the single letter), ``starttime`` (raw clock ticks) and ``rss_bytes``
  (resident pages x ``PAGE_KB`` x 1024) come from the stat line;
- ``uid`` is the owner of ``/proc/<pid>`` (``os.stat`` / ``Path.stat``) or the ``Uid:`` line of
  ``/proc/<pid>/status``; the fake tree keeps both in agreement;
- ``user`` is ``pwd.getpwuid(uid).pw_name``, looked up through the ``pwd`` module attribute and
  cached per uid. For a uid without an account it is ``None`` or the number as text;
- what cannot be read is ``None`` and the row stays;
- one pass opens at most two files per process (stat plus one).

Nothing reads the real /proc or the real user database.
"""

import builtins
import contextlib
import io
import json
import os
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

from rog_monitor import osinfo, procs
from tests.test_cli_modes import pin_os, run_main
from tests.test_procs_fixtures import FakeProc

try:
    import pwd
except ImportError:  # Windows has no user database module
    pwd = None

FIELDS = ("ppid", "uid", "user", "state", "starttime", "rss_bytes")
PAGE = 4 * 1024  # FakeProc pins PAGE_KB to 4


def identity_stat(pid, comm, ppid, state, starttime, utime, rss, cpu):
    """A /proc/<pid>/stat line. After ") ": 0 state, 1 ppid, 11 utime, 12 stime,
    19 starttime, 21 rss (pages), 36 processor."""
    tail = ["0"] * 47
    tail[0], tail[1], tail[11], tail[19] = state, str(ppid), str(utime), str(starttime)
    tail[21], tail[36] = str(rss), str(cpu)
    return f"{pid} ({comm}) " + " ".join(tail) + "\n"


class IdentityProc(FakeProc):
    """FakeProc with an owner per process and a count of the files opened in each one."""

    def __init__(self):
        super().__init__()
        self.owners = {}
        self.denied = {}  # pid -> OSError class raised by every way of finding its owner
        self.opens = Counter()

    def put(self, pid, comm="proc", uid=1000, ppid=1, state="S", starttime=100,
            utime=0, rss=256, cpu=3):
        d = self.root / str(pid)
        d.mkdir(exist_ok=True)
        (d / "stat").write_text(identity_stat(pid, comm, ppid, state, starttime, utime, rss, cpu))
        (d / "status").write_text(f"Name:\t{comm}\nUid:\t{uid}\t{uid}\t{uid}\t{uid}\n")
        self.owners[pid] = uid

    def _pid_of(self, path):
        if isinstance(path, int):
            return None
        try:
            parts = Path(os.fsdecode(path)).relative_to(self.root).parts
        except ValueError:
            return None
        return int(parts[0]) if parts and parts[0].isdigit() else None

    @contextlib.contextmanager
    def observed(self):
        """Fake the owners and count the opens while the reader runs."""

        def owned(real):
            def fake(path, *a, **kw):
                pid = self._pid_of(path)
                if pid is None:
                    return real(path, *a, **kw)
                if pid in self.denied:
                    raise self.denied[pid]("owner not readable")
                values = list(real(path, *a, **kw))
                # st_uid: only the directory shows the owner (the files inside can show root).
                is_dir = Path(os.fsdecode(path)).name == str(pid)
                values[4] = self.owners[pid] if is_dir else 0
                return os.stat_result(values)

            return fake

        def opened(real):
            def fake(path, *a, **kw):
                pid = self._pid_of(path)
                if pid is not None:
                    self.opens[pid] += 1
                    if pid in self.denied and os.fsdecode(path).endswith("status"):
                        raise self.denied[pid]("status not readable")
                return real(path, *a, **kw)

            return fake

        with mock.patch.object(os, "stat", owned(os.stat)), \
                mock.patch.object(os, "lstat", owned(os.lstat)), \
                mock.patch.object(os, "open", opened(os.open)), \
                mock.patch.object(io, "open", opened(io.open)), \
                mock.patch.object(builtins, "open", opened(builtins.open)):
            yield


@contextlib.contextmanager
def accounts(names):
    """A fake user database; yields the number of lookups per uid."""
    calls = Counter()

    def getpwuid(uid):
        calls[uid] += 1
        if uid not in names:
            raise KeyError(uid)
        return pwd.struct_passwd((names[uid], "x", uid, uid, "", "/nonexistent", "/bin/false"))

    with mock.patch.object(pwd, "getpwuid", getpwuid):
        yield calls


def two_samples(fp, specs, top=25):
    """Two reads with CPU time in between, so every process is in the live list."""
    for pid, spec in specs.items():
        fp.put(pid, **spec)
    reader = procs.ProcReader()
    with fp.observed():
        reader.read()
    for pid, spec in specs.items():
        fp.put(pid, **spec, utime=10)
    fp.total += 100
    with fp.observed():
        rows = reader.read(top=top)
    return reader, {r["pid"]: r for r in rows}


@unittest.skipUnless(pwd, "needs the pwd module")
class Identity(unittest.TestCase):
    def fields(self, row):
        self.assertLessEqual(set(FIELDS), set(row), "identity keys missing from the row")
        return {k: row[k] for k in FIELDS}

    def test_the_six_fields_of_each_process(self):
        specs = {
            1: {"comm": "init", "uid": 0, "ppid": 0, "state": "S", "starttime": 2, "rss": 2561},
            812: {"comm": "node", "uid": 61001, "ppid": 1, "state": "R",
                  "starttime": 123456, "rss": 53760},
            813: {"comm": "child", "uid": 61002, "ppid": 812, "state": "D",
                  "starttime": 123999, "rss": 1},
        }
        with IdentityProc() as fp, accounts({0: "root", 61001: "ana", 61002: "bo"}):
            _, rows = two_samples(fp, specs)
        self.assertEqual(set(rows), {1, 812, 813})
        self.assertEqual(self.fields(rows[1]), {
            "ppid": 0, "uid": 0, "user": "root", "state": "S",
            "starttime": 2, "rss_bytes": 2561 * PAGE})
        self.assertEqual(self.fields(rows[812]), {
            "ppid": 1, "uid": 61001, "user": "ana", "state": "R",
            "starttime": 123456, "rss_bytes": 220200960})
        self.assertEqual(self.fields(rows[813]), {
            "ppid": 812, "uid": 61002, "user": "bo", "state": "D",
            "starttime": 123999, "rss_bytes": PAGE})

    def test_name_with_spaces_and_parentheses_does_not_shift_the_fields(self):
        names = {21: "my (weird) app)", 22: "a) R 99 (b"}
        specs = {pid: {"comm": comm, "uid": 61010, "ppid": 7, "state": "Z",
                       "starttime": 555, "rss": 300} for pid, comm in names.items()}
        with IdentityProc() as fp, accounts({61010: "cy"}):
            _, rows = two_samples(fp, specs)
        for pid, comm in names.items():
            with self.subTest(comm=comm):
                self.assertEqual(rows[pid]["name"], comm)
                self.assertEqual(self.fields(rows[pid]), {
                    "ppid": 7, "uid": 61010, "user": "cy", "state": "Z",
                    "starttime": 555, "rss_bytes": 300 * PAGE})

    def test_live_list_and_full_list_have_the_same_row(self):
        specs = {31: {"uid": 61020, "ppid": 30, "starttime": 900, "rss": 512}}
        with IdentityProc() as fp, accounts({61020: "di"}):
            reader, live = two_samples(fp, specs)
            fp.total += 100
            with fp.observed():
                full = reader.read(top=100000, include_idle=True)
        self.assertEqual(self.fields(full[0]), self.fields(live[31]))
        self.assertEqual(set(full[0]), set(live[31]))

    def test_names_are_looked_up_once_per_uid(self):
        # 61033 has no account: the miss is remembered too.
        specs = {pid: {"uid": 61031 + pid % 3} for pid in range(100, 130)}
        with IdentityProc() as fp, accounts({61031: "eve", 61032: "fay"}) as calls:
            reader, _ = two_samples(fp, specs)
            for _tick in range(3):
                fp.total += 100
                with fp.observed():
                    rows = reader.read(top=100000, include_idle=True)
        self.assertEqual(len(rows), 30)
        for row in rows:
            got = self.fields(row)
            uid = 61031 + row["pid"] % 3
            self.assertEqual(got["uid"], uid)
            if uid == 61033:
                self.assertIn(got["user"], (None, "61033"))
            else:
                self.assertEqual(got["user"], {61031: "eve", 61032: "fay"}[uid])
        self.assertEqual(calls, {61031: 1, 61032: 1, 61033: 1})

    def test_a_reused_pid_shows_the_new_owner(self):
        with IdentityProc() as fp, accounts({61040: "gil", 61041: "hal"}):
            reader, rows = two_samples(fp, {40: {"uid": 61040, "starttime": 10}})
            self.assertEqual(self.fields(rows[40])["user"], "gil")
            fp.put(40, comm="other", uid=61041, starttime=999, utime=20)
            fp.total += 100
            with fp.observed():
                row = reader.read()[0]
        got = self.fields(row)
        self.assertEqual((got["uid"], got["user"], got["starttime"]), (61041, "hal", 999))

    def test_a_process_whose_owner_cannot_be_read_keeps_its_row(self):
        for error in (PermissionError, FileNotFoundError):  # not allowed, or just exited
            with self.subTest(error=error.__name__), IdentityProc() as fp, \
                    accounts({61050: "ida"}):
                fp.denied[52] = error
                _, rows = two_samples(fp, {
                    51: {"uid": 61050},
                    52: {"uid": 61050, "comm": "locked", "ppid": 9, "state": "R",
                         "starttime": 77, "rss": 1000},
                })
                self.assertEqual(set(rows), {51, 52})
                self.assertEqual(self.fields(rows[52]), {
                    "ppid": 9, "uid": None, "user": None, "state": "R",
                    "starttime": 77, "rss_bytes": 1000 * PAGE})
                self.assertEqual((rows[52]["name"], rows[52]["cpu"]), ("locked", 10.0))
                self.assertEqual(self.fields(rows[51])["user"], "ida")

    def test_500_processes_cost_at_most_one_extra_file_each(self):
        specs = {pid: {"uid": 61060 + pid % 3, "rss": pid} for pid in range(1000, 1500)}
        names = {61060: "jo", 61061: "kim", 61062: "lee"}
        # A long scan limit: a busy machine must not truncate the pass.
        with mock.patch.object(procs, "_SCAN_TIMEOUT_S", 60), IdentityProc() as fp, \
                accounts(names) as calls:
            reader, _ = two_samples(fp, specs)
            for tick in range(2):
                fp.opens.clear()
                fp.total += 100
                with fp.observed():
                    rows = reader.read(top=100000, include_idle=True)
                with self.subTest(tick=tick):
                    self.assertEqual(len(fp.opens), 500)  # the counter sees every process
                    self.assertLessEqual(max(fp.opens.values()), 2)
        self.assertEqual(len(rows), 500)
        for row in rows:
            got = self.fields(row)
            self.assertEqual((got["user"], got["rss_bytes"]),
                             (names[61060 + row["pid"] % 3], row["pid"] * PAGE))
        self.assertEqual(calls, {61060: 1, 61061: 1, 61062: 1})

    @unittest.skipUnless(osinfo.IS_LINUX, "exercises the Linux /proc reader")
    def test_procs_all_prints_the_fields(self):
        spec = {"comm": "busy", "uid": 61070, "ppid": 1, "starttime": 4242, "rss": 256}
        with IdentityProc() as fp, accounts({61070: "max"}):
            fp.put(42, **spec)

            def tick(*_):
                fp.put(42, **spec, utime=20)
                fp.total += 100

            with pin_os("linux"), mock.patch("time.sleep", side_effect=tick), fp.observed():
                rc, out, _ = run_main(["--procs-all"])
        self.assertEqual(rc, 0)
        row = json.loads(out)["procs"][0]
        self.assertEqual(self.fields(row), {
            "ppid": 1, "uid": 61070, "user": "max", "state": "S",
            "starttime": 4242, "rss_bytes": 256 * PAGE})


if __name__ == "__main__":
    unittest.main()
