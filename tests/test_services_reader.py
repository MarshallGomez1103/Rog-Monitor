"""The read-only list of systemd services and autostart applications.

Interface these tests rely on:
 - ``python -m rog_monitor.services --json``; ``services.main(["--json"])`` prints one JSON
   object and returns 0, also when nothing could be read (the desktop shells drop the output
   of a module that exits with an error).
 - Commands run through ``subprocess.run``, looked up when the reader is called, with an argv
   list, ``stdin=DEVNULL`` and ``timeout=5``. The argv goes through ``flatpak_host.host_argv``.
 - The command is the bare name ``systemctl``, found through PATH when it runs. The reader does
   not check first that it exists (no ``shutil.which``): a missing command is the
   ``FileNotFoundError`` of ``subprocess.run``, and through the bridge it lives on the host.
 - ``systemctl --user`` is the user scope; without ``--user`` it is the system scope.
 - Autostart files are ``*.desktop`` in ``$XDG_CONFIG_HOME/autostart`` (else
   ``$HOME/.config/autostart``; scope "user") and in ``autostart`` under each directory of
   ``$XDG_CONFIG_DIRS`` (else ``/etc/xdg``; scope "system"). A user file hides the system
   file of the same name.
   ``id`` is the file name. ``Hidden=true`` or ``X-GNOME-Autostart-enabled=false`` means
   ``enabled: false``.
 - A directory that does not exist is empty, not unreadable.
 - The home directory never appears in a reply, wherever it came from.

Left open: unit files with no loaded unit, the order of the rows, and whether a failed
``list-unit-files`` alone is named in ``partial``.
"""

import contextlib
import importlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import flatpak_host as fh

SRC = str(Path(__file__).resolve().parents[1] / "src")
SCOPES = ("system", "user")
VERBS = ("list-units", "list-unit-files")
SERVICE_KEYS = {"id", "scope", "description", "active", "sub", "enabled"}
AUTOSTART_KEYS = {"id", "name", "enabled", "scope"}
NEEDS_POSIX = unittest.skipUnless(os.name == "posix", "systemd and XDG directories are POSIX")


def unit(name, description="A service", active="active", sub="running"):
    return {"unit": name, "load": "loaded", "active": active, "sub": sub, "description": description}


def unit_file(name, state="enabled"):
    return {"unit_file": name, "state": state, "preset": "disabled"}


def default_units():
    return {
        "system": [unit("sshd.service", "OpenSSH server"),
                   unit("bluetooth.service", "Bluetooth", "inactive", "dead"),
                   unit("run-u1.service", "No unit file", "failed", "failed")],
        "user": [unit("pipewire.service", "Sound server")],
    }


def default_unit_files():
    return {
        "system": [unit_file("sshd.service"), unit_file("bluetooth.service", "disabled")],
        "user": [unit_file("pipewire.service", "static")],
    }


class Systemctl:
    """Stands in for subprocess.run and answers like systemctl, options included."""

    def __init__(self, leak):
        self.units, self.files = default_units(), default_unit_files()
        self.broken = {}  # (scope, verb) -> "rc" | "timeout" | "missing" | "garbage" | "notlist"
        self.leak = leak  # a private path that error texts carry
        self.calls = []

    def break_(self, how, scopes=SCOPES, verbs=VERBS):
        self.broken.update({(s, v): how for s in scopes for v in verbs})

    def __call__(self, argv, *args, **kw):
        self.calls.append((argv, args, kw))
        words = [str(a) for a in argv]
        if words[:2] == [fh.SPAWN, "--host"]:
            words = words[2:]
        line = " ".join(words)
        scope = "user" if "--user" in words else "system"
        verb = next((w for w in words if w in VERBS), None)
        how = self.broken.get((scope, verb))
        if how == "timeout":
            raise subprocess.TimeoutExpired(argv, kw.get("timeout"))
        if how == "missing":
            raise FileNotFoundError(2, "No such file or directory", f"{self.leak}/bin/systemctl")
        rc, out = 0, ""
        if how == "rc" or verb is None or os.path.basename(words[0]) != "systemctl":
            rc = 1
        elif how == "garbage":
            out = f"Failed to connect to bus: {self.leak}/bus\n"
        elif how == "notlist":
            out = json.dumps({"error": f"{self.leak}/bus"})
        else:
            rows = list((self.units if verb == "list-units" else self.files)[scope])
            if not re.search(r"(--type[= ]|-t ?)service\b", line):
                rows.append(unit("dbus.socket") if verb == "list-units" else unit_file("dbus.socket"))
            if verb == "list-units" and not {"--all", "-a"} & set(words):
                rows = [r for r in rows if r["active"] != "inactive"]
            is_json = re.search(r"(--output[= ]|-o ?)json\b", line)
            out = json.dumps(rows) if is_json else "UNIT LOAD ACTIVE SUB DESCRIPTION\n"
        err = f"Failed to connect to bus: {self.leak}/bus\n" if rc or how else ""
        if not (kw.get("text") or kw.get("encoding") or kw.get("universal_newlines")):
            out, err = out.encode(), err.encode()
        if kw.get("check") and rc:
            raise subprocess.CalledProcessError(rc, argv, out, err)
        return subprocess.CompletedProcess(argv, rc, out, err)


@NEEDS_POSIX
class Case(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.home = self.tmp / "home"
        self.user_dir = self.home / ".config" / "autostart"
        self.system_dir = self.tmp / "xdg" / "autostart"
        self.user_dir.mkdir(parents=True)
        self.system_dir.mkdir(parents=True)
        self.systemctl = Systemctl(leak=str(self.home))
        self.env = {"HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home / ".config"),
                    "XDG_CONFIG_DIRS": str(self.tmp / "xdg"), "PATH": str(self.tmp / "bin")}

    def desktop(self, directory, filename, *lines, raw=None):
        path = directory / filename
        if raw is None:
            raw = "\n".join(("[Desktop Entry]", "Type=Application", *lines, "")).encode()
        path.write_bytes(raw)
        return path

    def lock(self, *directories):
        if os.geteuid() == 0:
            self.skipTest("root can read a mode 000 directory")
        for d in directories:
            d.chmod(0)
            self.addCleanup(d.chmod, 0o700)

    def read(self, bridge=False):
        out = io.StringIO()
        with mock.patch.dict(os.environ, self.env, clear=True), \
                mock.patch.object(fh, "enabled", return_value=bridge), \
                mock.patch.object(subprocess, "run", self.systemctl):
            sys.modules.pop("rog_monitor.services", None)
            services = importlib.import_module("rog_monitor.services")
            with contextlib.redirect_stdout(out):
                rc = services.main(["--json"])
        self.assertEqual(rc, 0)
        reply = json.loads(out.getvalue())
        self.assertNotIn(str(self.tmp), json.dumps(reply), "a host path is in the reply")
        return reply

    def ok(self, **kw):
        reply = self.read(**kw)
        self.assertEqual(set(reply), {"ok", "partial", "services", "autostart"})
        self.assertIs(reply["ok"], True)
        for row in reply["services"]:
            self.assertEqual(set(row), SERVICE_KEYS)
        for row in reply["autostart"]:
            self.assertEqual(set(row), AUTOSTART_KEYS)
        return reply

    @staticmethod
    def services(reply):
        rows = {(r["scope"], r["id"]): r for r in reply["services"]}
        assert len(rows) == len(reply["services"]), "a service is listed twice"
        return rows

    @staticmethod
    def autostart(reply):
        rows = {r["id"]: r for r in reply["autostart"]}
        assert len(rows) == len(reply["autostart"]), "an autostart entry is listed twice"
        return rows


class Normal(Case):
    def test_both_scopes_with_the_enabled_state_of_each_unit_file(self):
        reply = self.ok()
        self.assertEqual(reply["partial"], [])
        rows = self.services(reply)
        self.assertEqual(
            {k: (r["description"], r["active"], r["sub"], r["enabled"]) for k, r in rows.items()},
            {("system", "sshd.service"): ("OpenSSH server", "active", "running", "enabled"),
             ("system", "bluetooth.service"): ("Bluetooth", "inactive", "dead", "disabled"),
             ("system", "run-u1.service"): ("No unit file", "failed", "failed", None),
             ("user", "pipewire.service"): ("Sound server", "active", "running", "static")})

    def test_autostart_entries_of_the_user_and_of_the_system(self):
        self.desktop(self.user_dir, "example.desktop", "Name=Example", f"Exec={self.home}/bin/example",
                     f"Icon={self.home}/icon.png")
        self.desktop(self.user_dir, "hidden.desktop", "Name=Hidden", "Hidden=true")
        self.desktop(self.user_dir, "gnome.desktop", "Name=Gnome", "X-GNOME-Autostart-enabled=false")
        self.desktop(self.system_dir, "vendor.desktop", "Name=Vendor")
        self.desktop(self.system_dir, "shared.desktop", "Name=Shared")
        self.desktop(self.user_dir, "shared.desktop", "Name=Shared", "Hidden=true")
        reply = self.ok()
        self.assertEqual(reply["partial"], [])
        self.assertEqual(
            {k: (r["name"], r["enabled"], r["scope"]) for k, r in self.autostart(reply).items()},
            {"example.desktop": ("Example", True, "user"),
             "hidden.desktop": ("Hidden", False, "user"),
             "gnome.desktop": ("Gnome", False, "user"),
             "vendor.desktop": ("Vendor", True, "system"),
             "shared.desktop": ("Shared", False, "user")})

    def test_without_xdg_config_home_the_user_folder_is_under_home(self):
        del self.env["XDG_CONFIG_HOME"]
        self.desktop(self.user_dir, "example.desktop", "Name=Example")
        self.assertEqual(list(self.autostart(self.ok())), ["example.desktop"])

    def test_nothing_installed_is_an_empty_list_not_a_failure(self):
        self.systemctl.units = {s: [] for s in SCOPES}
        self.systemctl.files = {s: [] for s in SCOPES}
        self.user_dir.rmdir()
        self.system_dir.rmdir()
        self.assertEqual(self.ok(), {"ok": True, "partial": [], "services": [], "autostart": []})


class Commands(Case):
    def test_each_command_takes_no_input_and_has_a_five_second_limit(self):
        self.ok()
        self.assertTrue(self.systemctl.calls)
        for argv, args, kw in self.systemctl.calls:
            self.assertIsInstance(argv, (list, tuple))
            self.assertEqual(args, ())
            self.assertFalse(kw.get("shell"))
            self.assertEqual(kw.get("stdin"), subprocess.DEVNULL, argv)
            self.assertEqual(kw.get("timeout"), 5, argv)

    def test_it_only_lists_and_writes_nothing(self):
        self.desktop(self.user_dir, "example.desktop", "Name=Example")

        def tree():
            return {str(p): p.read_bytes() if p.is_file() else None for p in self.tmp.rglob("*")}

        before = tree()
        self.ok()
        self.assertEqual(tree(), before)
        self.assertTrue(self.systemctl.calls)
        changing = {"start", "stop", "restart", "reload", "enable", "disable", "reenable", "mask", "unmask",
                    "kill", "preset", "revert", "edit", "link", "daemon-reload", "set-property", "isolate"}
        for argv, _args, _kw in self.systemctl.calls:
            self.assertFalse(changing & set(argv), argv)
            self.assertTrue(set(VERBS) & set(argv), argv)

    def test_inside_a_flatpak_with_the_bridge_they_run_on_the_host(self):
        rows = self.services(self.ok(bridge=True))
        self.assertIn(("system", "sshd.service"), rows)
        self.assertIn(("user", "pipewire.service"), rows)
        for argv, _args, _kw in self.systemctl.calls:
            self.assertEqual(list(argv[:2]), [fh.SPAWN, "--host"], argv)


class Failures(Case):
    HOW = ("rc", "timeout", "missing", "garbage", "notlist")

    def test_one_scope_fails_and_the_rest_is_still_listed(self):
        self.desktop(self.user_dir, "example.desktop", "Name=Example")
        for scope, other in (SCOPES, SCOPES[::-1]):
            for how in self.HOW:
                with self.subTest(scope=scope, how=how):
                    self.systemctl.broken = {}
                    self.systemctl.break_(how, scopes=(scope,))
                    reply = self.ok()
                    self.assertEqual(reply["partial"], [scope])
                    self.assertEqual({r["scope"] for r in reply["services"]}, {other})
                    self.assertEqual(list(self.autostart(reply)), ["example.desktop"])

    def test_failed_list_units_names_the_scope(self):
        self.systemctl.break_("rc", scopes=("user",), verbs=("list-units",))
        reply = self.ok()
        self.assertEqual(reply["partial"], ["user"])
        self.assertIn(("system", "sshd.service"), self.services(reply))

    def test_without_the_unit_files_the_enabled_state_is_null(self):
        self.systemctl.break_("rc", scopes=("system",), verbs=("list-unit-files",))
        reply = self.ok()
        row = self.services(reply)[("system", "sshd.service")]
        self.assertEqual((row["active"], row["enabled"]), ("active", None))
        self.assertIn(reply["partial"], ([], ["system"]))

    def test_unreadable_autostart_folder_is_named_and_the_others_are_listed(self):
        self.desktop(self.system_dir, "vendor.desktop", "Name=Vendor")
        self.lock(self.user_dir)
        reply = self.ok()
        self.assertEqual(reply["partial"], ["autostart"])
        self.assertEqual(list(self.autostart(reply)), ["vendor.desktop"])
        self.assertIn(("system", "sshd.service"), self.services(reply))

    def test_only_autostart_readable_is_still_a_reply(self):
        self.desktop(self.user_dir, "example.desktop", "Name=Example")
        self.systemctl.break_("missing")
        reply = self.ok()
        self.assertEqual(sorted(reply["partial"]), ["system", "user"])
        self.assertEqual(reply["services"], [])
        self.assertEqual(list(self.autostart(reply)), ["example.desktop"])

    def test_nothing_readable(self):
        self.lock(self.user_dir, self.system_dir)
        for how in self.HOW:
            with self.subTest(how=how):
                self.systemctl.broken = {}
                self.systemctl.break_(how)
                reply = self.read()
                self.assertIs(reply.get("ok"), False)
                self.assertEqual(reply.get("code"), "services_unavailable")
                self.assertIsInstance(reply.get("err"), str)
                self.assertTrue(reply["err"])
                self.assertFalse(reply.get("services"))


class OddNames(Case):
    def test_escaped_and_templated_unit_names_are_kept_as_they_are(self):
        names = [r"app-org.example.My\x2dTool@autostart.service", r"dbus-:1.2-org.a11y.atspi.Registry@0.service"]
        text = 'Caf\u00e9 "quoted" \u2014 \u65e5\u672c'
        self.systemctl.units["user"] = [unit(n, text) for n in names]
        self.systemctl.files["user"] = [unit_file(names[0], "generated")]
        rows = self.services(self.ok())
        self.assertEqual((rows[("user", names[0])]["description"], rows[("user", names[0])]["enabled"]),
                         (text, "generated"))
        self.assertIsNone(rows[("user", names[1])]["enabled"])

    def test_a_home_path_in_a_description_does_not_reach_the_reply(self):
        # A transient unit carries its command line as its description.
        self.systemctl.units["user"] = [unit("run-u2.service", f"{self.home}/bin/job --watch")]
        self.assertIn(("user", "run-u2.service"), self.services(self.ok()))

    def test_odd_autostart_files_do_not_hide_the_good_ones(self):
        self.desktop(self.user_dir, "My App (beta).desktop", "Name[es]=Mi aplicaci\u00f3n", "Name=My App 100%",
                     "[Desktop Action new]", "Name=New window")
        self.desktop(self.user_dir, "ni\u00f1o.desktop", "Name=Ni\u00f1o")
        self.desktop(self.user_dir, "unnamed.desktop", "Exec=true")
        self.desktop(self.user_dir, "binary.desktop", raw=b"\xff\xfe\x00 not a desktop file")
        self.desktop(self.user_dir, "notes.txt", "Name=Not an entry")
        (self.user_dir / "folder.desktop").mkdir()
        (self.user_dir / "dangling.desktop").symlink_to(self.tmp / "nowhere")
        reply = self.ok()
        rows = self.autostart(reply)
        self.assertEqual(rows["My App (beta).desktop"]["name"], "My App 100%")
        self.assertEqual(rows["ni\u00f1o.desktop"]["name"], "Ni\u00f1o")
        self.assertTrue(rows["unnamed.desktop"]["name"])
        self.assertNotIn("notes.txt", rows)
        self.assertNotIn("folder.desktop", rows)


@unittest.skipUnless(sys.platform.startswith("linux"), "needs a /bin/sh stand-in for systemctl")
class CommandLine(unittest.TestCase):
    def test_python_m_prints_the_reply_as_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "systemctl"
            fake.write_text("#!/bin/sh\necho '[]'\n")
            fake.chmod(0o755)
            env = {"HOME": tmp, "XDG_CONFIG_DIRS": str(Path(tmp) / "xdg"), "PATH": tmp, "PYTHONPATH": SRC}
            r = subprocess.run([sys.executable, "-m", "rog_monitor.services", "--json"], env=env, cwd=tmp,
                               capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), {"ok": True, "partial": [], "services": [], "autostart": []})


if __name__ == "__main__":
    unittest.main()
