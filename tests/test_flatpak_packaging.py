"""Flatpak (packaging/flatpak): static consistency of the manifest, .desktop and metainfo.

The real build runs in .github/workflows/flatpak.yml. These tests check that the manifest is valid JSON,
that the id matches in all three files, that every remote source carries a
sha256 and a version pinned the same as the repo lockfiles, and that the default permissions
stay "monitoring only" (docs/FLATPAK.md explains why).
"""

import configparser
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FLATPAK = ROOT / "packaging" / "flatpak"
APP_ID = "io.github.marshallgomez1103.RogMonitor"
MANIFEST = json.loads((FLATPAK / f"{APP_ID}.json").read_text())
METAINFO = ET.parse(FLATPAK / f"{APP_ID}.metainfo.xml").getroot()


def desktop_entry():
    cp = configparser.ConfigParser(interpolation=None, strict=True)
    cp.optionxform = str  # .desktop keys are case-sensitive
    cp.read(FLATPAK / f"{APP_ID}.desktop", encoding="utf-8")
    return cp["Desktop Entry"]


def sources():
    for module in MANIFEST["modules"]:
        for src in module.get("sources", []):
            yield module["name"], src


class Identity(unittest.TestCase):
    def test_same_id_everywhere(self):
        self.assertEqual(MANIFEST["id"], APP_ID)
        self.assertEqual(METAINFO.findtext("id"), APP_ID)
        self.assertEqual(METAINFO.find("launchable").text, f"{APP_ID}.desktop")
        self.assertEqual(desktop_entry()["Icon"], APP_ID)

    def test_runtime_and_electron_base_match(self):
        self.assertEqual(MANIFEST["runtime"], "org.freedesktop.Platform")
        self.assertEqual(MANIFEST["sdk"], "org.freedesktop.Sdk")
        self.assertEqual(MANIFEST["base"], "org.electronjs.Electron2.BaseApp")
        self.assertEqual(MANIFEST["base-version"], MANIFEST["runtime-version"])

    def test_desktop_entry_launches_the_installed_command(self):
        entry = desktop_entry()
        self.assertEqual(entry["Type"], "Application")
        self.assertEqual(entry["Exec"].split()[0], MANIFEST["command"])
        self.assertIn(f"/app/bin/{MANIFEST['command']}", "\n".join(MANIFEST["modules"][-1]["build-commands"]))
        # Same as desktop/start.sh (--class=rog-monitor): the taskbar matches window and icon.
        self.assertEqual(entry["StartupWMClass"], "rog-monitor")
        self.assertIn("--class=rog-monitor", (FLATPAK / "rog-monitor-desktop.sh").read_text())

    def test_metainfo_basics(self):
        self.assertEqual(METAINFO.get("type"), "desktop-application")
        self.assertEqual(METAINFO.findtext("project_license"), "MIT")
        self.assertEqual(METAINFO.findtext("metadata_license"), "CC0-1.0")
        self.assertIsNotNone(METAINFO.find("content_rating"))
        self.assertEqual(METAINFO.find("provides/binary").text, "rog-monitor")
        version = (ROOT / "VERSION").read_text().strip()
        self.assertEqual(METAINFO.find("releases/release").get("version"), version)
        # The description promises no control: the Flatpak is monitoring only.
        self.assertIn("monitoring only", " ".join(METAINFO.find("description").itertext()))


class Sources(unittest.TestCase):
    def test_remote_sources_are_https_and_pinned(self):
        remote = [(m, s) for m, s in sources() if "url" in s]
        self.assertGreaterEqual(len(remote), 5)
        for module, src in remote:
            with self.subTest(url=src["url"]):
                self.assertTrue(src["url"].startswith("https://"))
                self.assertRegex(src.get("sha256", ""), r"^[0-9a-f]{64}$")

    def test_python_wheels_match_requirements_lock(self):
        lock = {}
        for line in (ROOT / "requirements-lock.txt").read_text().splitlines():
            m = re.match(r"^([A-Za-z0-9_.-]+)==(\S+)$", line.strip())
            if m:
                lock[m.group(1).lower().replace("_", "-")] = m.group(2)
        wheels = {}
        for _module, src in sources():
            name = src.get("url", "").rsplit("/", 1)[-1]
            if name.endswith(".whl"):
                dist, ver = name.split("-")[:2]
                wheels[dist.lower().replace("_", "-")] = ver
                self.assertTrue(name.endswith("-py3-none-any.whl"), f"{name}: pure wheel, no binaries")
        self.assertEqual(wheels, lock)

    def test_electron_zip_matches_package_lock(self):
        lock = json.loads((ROOT / "desktop" / "package-lock.json").read_text())
        version = lock["packages"]["node_modules/electron"]["version"]
        zips = [s for _m, s in sources() if "electron/releases" in s.get("url", "")]
        self.assertEqual(len(zips), 1)
        self.assertIn(f"/v{version}/electron-v{version}-linux-x64.zip", zips[0]["url"])
        self.assertEqual(zips[0]["dest"], "electron")

    def test_repo_dir_source_skips_local_trees(self):
        dirs = [s for _m, s in sources() if s.get("type") == "dir"]
        self.assertEqual(len(dirs), 1)
        self.assertEqual((FLATPAK / dirs[0]["path"]).resolve(), ROOT)
        for skip in (".git", ".venv", "desktop/node_modules", "desktop/dist"):
            self.assertIn(skip, dirs[0]["skip"])

    def test_build_commands_only_install_files_that_exist(self):
        cmds = "\n".join(c for m in MANIFEST["modules"] for c in m.get("build-commands", []))
        for rel in re.findall(r"\b((?:packaging|desktop)/[\w./-]+\.\w+)\b", cmds):
            if "*" not in rel:
                with self.subTest(rel=rel):
                    self.assertTrue((ROOT / rel).is_file(), rel)


class Permissions(unittest.TestCase):
    ARGS = MANIFEST["finish-args"]

    def test_default_is_monitoring_only(self):
        # None of these goes in the manifest: escaping the sandbox (flatpak-spawn --host),
        # the whole home/host, all devices, network or the system bus. They are user opt-ins.
        forbidden = re.compile(
            r"^--(talk-name=org\.freedesktop\.Flatpak|filesystem=(host|home|/)|device=all|"
            r"share=network|socket=system-bus|socket=session-bus|system-talk-name=|allow=devel)"
        )
        self.assertEqual([a for a in self.ARGS if forbidden.match(a)], [])

    def test_filesystem_access_is_scoped_to_the_app_dirs(self):
        fs_args = [a for a in self.ARGS if a.startswith("--filesystem=")]
        self.assertEqual(sorted(fs_args), [
            "--filesystem=xdg-config/rog-monitor:create",
            "--filesystem=xdg-data/rog-monitor:create",
        ])

    def test_gui_basics_present(self):
        for arg in ("--socket=wayland", "--socket=fallback-x11", "--device=dri", "--share=ipc"):
            self.assertIn(arg, self.ARGS)

    def test_launchers_share_config_with_python_and_use_zypak(self):
        env = (FLATPAK / "flatpak-env.sh").read_text()
        self.assertIn('"$HOME/.config/rog-monitor"', env)
        self.assertIn('"$HOME/.local/share/rog-monitor"', env)
        self.assertIn("PYTHONPATH=\"/app/lib/rog-monitor/src", env)
        self.assertIn("exec zypak-wrapper /app/lib/rog-monitor/electron/electron", (FLATPAK / "rog-monitor-desktop.sh").read_text())
        self.assertIn("exec python3 -m rog_monitor", (FLATPAK / "rog-monitor.sh").read_text())


class LauncherEnv(unittest.TestCase):
    """flatpak-env.sh with a fake HOME: links Python's config to the host's, once."""

    def run_env(self, home, **extra):
        env = {"PATH": "/usr/bin:/bin", "HOME": str(home), **extra}
        script = f'. "{FLATPAK / "flatpak-env.sh"}" && printf %s "$PYTHONPATH"'
        return subprocess.run(["sh", "-c", script], env=env, capture_output=True, text=True, check=True).stdout

    def test_links_sandbox_xdg_dirs_to_host_dirs(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".config" / "rog-monitor").mkdir(parents=True)
            sandbox_cfg = home / ".var" / "app" / APP_ID / "config"
            sandbox_data = home / ".var" / "app" / APP_ID / "data"
            out = self.run_env(home, XDG_CONFIG_HOME=str(sandbox_cfg), XDG_DATA_HOME=str(sandbox_data),
                               PYTHONPATH="/x")
            self.assertEqual(out, "/app/lib/rog-monitor/src:/x")
            self.assertEqual(os.readlink(sandbox_cfg / "rog-monitor"), str(home / ".config" / "rog-monitor"))
            self.assertEqual(os.readlink(sandbox_data / "rog-monitor"), str(home / ".local" / "share" / "rog-monitor"))
            # second time: touches nothing
            self.run_env(home, XDG_CONFIG_HOME=str(sandbox_cfg), XDG_DATA_HOME=str(sandbox_data))
            self.assertTrue((sandbox_cfg / "rog-monitor").is_symlink())

    def test_existing_real_dir_is_left_alone_and_host_layout_is_a_no_op(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sandbox_cfg = home / "sb"
            (sandbox_cfg / "rog-monitor").mkdir(parents=True)
            self.run_env(home, XDG_CONFIG_HOME=str(sandbox_cfg), XDG_DATA_HOME=str(home / ".local" / "share"))
            self.assertFalse((sandbox_cfg / "rog-monitor").is_symlink())
            # XDG_DATA_HOME == ~/.local/share: same directory, no link to itself
            self.assertFalse((home / ".local" / "share" / "rog-monitor").exists())
            self.assertEqual(self.run_env(home), "/app/lib/rog-monitor/src")


class SmokeScript(unittest.TestCase):
    """packaging/flatpak/smoke.sh (what CI runs on the real build) against a fake `flatpak`
    that installs the app with the manifest's own build-commands into a temp /app."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        tmp = Path(cls.tmp.name)
        stage = tmp / "stage"
        stage.mkdir()
        for name in ("src", "VERSION", "requirements.txt", "desktop", "packaging"):
            (stage / name).symlink_to(ROOT / name)
        (stage / "electron").mkdir()
        fake_electron = stage / "electron" / "electron"
        fake_electron.write_text("#!/bin/sh\nexit 0\n")
        fake_electron.chmod(0o755)
        cls.app = tmp / "app"
        cmds = [c for m in MANIFEST["modules"] if m["name"] == "rog-monitor" for c in m["build-commands"]]
        for cmd in cmds:
            subprocess.run(["sh", "-c", cmd.replace("/app/", f"{cls.app}/")], cwd=stage, check=True)
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        flatpak = bin_dir / "flatpak"
        flatpak.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ROOT / "tests" / "fixtures" / "fake_flatpak.py"}" "$@"\n')
        flatpak.chmod(0o755)
        cls.flatpak = flatpak

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def smoke(self, manifest=FLATPAK / f"{APP_ID}.json"):
        work = Path(self.tmp.name) / "work"
        shutil.rmtree(work, ignore_errors=True)
        (work / "home").mkdir(parents=True)
        env = {
            "PATH": f"{Path(sys.executable).parent}:/usr/bin:/bin",
            "HOME": str(work / "home"),
            "FLATPAK": str(self.flatpak),
            "PY": sys.executable,
            "FAKE_APP": str(self.app),
            "FAKE_MANIFEST": str(manifest),
        }
        version = (ROOT / "VERSION").read_text().strip()
        return subprocess.run(["bash", str(FLATPAK / "smoke.sh"), APP_ID, version], cwd=work, env=env,
                              capture_output=True, text=True, timeout=180)

    def test_smoke_passes_on_the_manifest_layout(self):
        r = self.smoke()
        self.assertEqual(r.returncode, 0, r.stdout[-2000:] + r.stderr[-2000:])
        self.assertIn("ALL FLATPAK SMOKE CHECKS PASSED", r.stdout)

    def test_smoke_fails_when_the_sandbox_can_escape(self):
        bad = dict(MANIFEST, **{"finish-args": MANIFEST["finish-args"] + ["--talk-name=org.freedesktop.Flatpak"]})
        path = Path(self.tmp.name) / "bad.json"
        path.write_text(json.dumps(bad))
        r = self.smoke(path)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("sandbox escape", r.stderr)

    def test_smoke_fails_when_network_is_shared(self):
        bad = dict(MANIFEST, **{"finish-args": MANIFEST["finish-args"] + ["--share=network"]})
        path = Path(self.tmp.name) / "net.json"
        path.write_text(json.dumps(bad))
        r = self.smoke(path)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("network is shared", r.stderr)

    def test_smoke_fails_when_the_config_folder_is_not_shared(self):
        args = [a for a in MANIFEST["finish-args"] if not a.startswith("--filesystem=xdg-config/rog-monitor")]
        bad = dict(MANIFEST, **{"finish-args": args})
        path = Path(self.tmp.name) / "nocfg.json"
        path.write_text(json.dumps(bad))
        r = self.smoke(path)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("sandbox config/data folders", r.stderr)


if __name__ == "__main__":
    unittest.main()
