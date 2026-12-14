"""scripts/install-system.sh sin root: --dry-run y ROG_PREFIX (CP-1.07).

Nunca toca el sistema vivo: el instalador real solo corre contra un prefijo
temporal o en modo --dry-run.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
INSTALLER = REPO / "scripts" / "install-system.sh"
ROOT_SCRIPTS = ["rog-profile-sync.sh", "rog-power-source.sh", "apply-gpu-clocks.sh",
                "apply-power-control.sh", "rog-ctl.sh"]
SAFE_MODE = REPO / "scripts" / "rog-monitor-safe-mode.sh"

# Lo que instalan install-system.sh, enable-asusd.sh y enable-cpu-power.sh (relativo al prefijo).
INSTALLED_FILES = [
    "usr/share/polkit-1/actions/org.rogmonitor.helpers.policy",
    "etc/polkit-1/rules.d/49-rog-monitor.rules",
    "etc/systemd/system/rog-profile-sync.service",
    "etc/systemd/system/rog-thermal-guardian.service",
    "etc/systemd/system/rog-battery-limit.service",
    "etc/systemd/system/rog-power-source.service",
    "etc/systemd/system-sleep/rog-battery-limit",
    "etc/udev/rules.d/99-rog-power-source.rules",
    "etc/tmpfiles.d/rog-monitor-rapl.conf",
    "etc/profile.d/rog-aura-only.sh",
    "usr/local/bin/asusd",
    "usr/local/sbin/rog-profile-sync",
    "usr/local/share/asusd/aura_support.ron",
    "usr/local/share/dbus-1/system.d/asusd.conf",
    "etc/dbus-1/system.d/asusd.conf",
    "etc/systemd/system/rog-thermal-guardian.service.d/override.conf",
    "usr/local/libexec/rog-monitor/rog-ctl.sh",
    "usr/local/lib/rog-monitor/rog_monitor/power_control.py",
    "run/rog-monitor/calibrating",
]
KEPT_CONFIG = ["etc/rog-monitor/battery.conf", "etc/asusd/asusd.env"]


def run_installer(*args: str, prefix: str | None = None,
                  extra_env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items()
           if k not in ("ROG_PREFIX", "SUDO_USER", "PKEXEC_UID")}
    if prefix:
        env["ROG_PREFIX"] = prefix
    env.update(extra_env or {})
    return subprocess.run(["bash", str(INSTALLER), *args], capture_output=True, text=True,
                          stdin=subprocess.DEVNULL, env=env, timeout=60)


class InstallDryRun(unittest.TestCase):
    def test_dry_run_prints_and_changes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = run_installer("--dry-run", prefix=tmp)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("[dry-run] install", r.stdout)
            self.assertIn("/usr/local/libexec/rog-monitor/rog-ctl.sh", r.stdout)
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_dry_run_without_prefix_runs_as_normal_user(self):
        r = run_installer("--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("DRY-RUN", r.stdout)

    def test_refuses_without_root_and_without_prefix(self):
        if os.geteuid() == 0:
            self.skipTest("corre como root")
        r = run_installer()
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("root", r.stderr)

    def test_unknown_option_rejected(self):
        self.assertEqual(run_installer("--nope").returncode, 2)


class InstallIntoPrefix(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.prefix = Path(cls._tmp.name)
        cls.result = run_installer(prefix=str(cls.prefix))
        cls.libexec = cls.prefix / "usr/local/libexec/rog-monitor"
        cls.pylib = cls.prefix / "usr/local/lib/rog-monitor"

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def test_exit_ok(self):
        self.assertEqual(self.result.returncode, 0, self.result.stderr)

    def test_helpers_and_version(self):
        for name in ["rog-py.sh", "rog-ctl.sh", "apply-power-control.sh", "apply-gpu-clocks.sh",
                     "calibrate-fans.sh", "enable-asusd.sh", "rog-profile-sync.sh",
                     "rog-thermal-guardian.sh", "rog-battery-limit.sh", "rog-monitor-safe-mode.sh",
                     "rog-amdgpu.sh"]:
            p = self.libexec / name
            self.assertTrue(p.is_file(), name)
            self.assertEqual(p.stat().st_mode & 0o777, 0o755, name)
        self.assertEqual((self.libexec / "VERSION").read_text().strip(),
                         (REPO / "VERSION").read_text().strip())

    def test_python_package_copied_clean(self):
        pkg = self.pylib / "rog_monitor"
        self.assertTrue((pkg / "power_control.py").is_file())
        self.assertTrue((pkg / "device_profiles.json").is_file())
        files = [p for p in pkg.rglob("*") if p.is_file()]
        self.assertFalse([p for p in files if "__pycache__" in p.parts or p.suffix == ".pyc"])
        self.assertTrue(all(p.stat().st_mode & 0o777 == 0o644 for p in files))
        self.assertTrue(all(d.stat().st_mode & 0o777 == 0o755 for d in pkg.rglob("*") if d.is_dir()))
        self.assertFalse((self.pylib / ".rog_monitor.new").exists())

    def test_units_point_to_libexec_not_repo(self):
        units = self.prefix / "etc/systemd/system"
        for name in ["rog-profile-sync.service", "rog-thermal-guardian.service",
                     "rog-battery-limit.service"]:
            text = (units / name).read_text()
            self.assertIn("ExecStart=", text)
            self.assertIn("/usr/local/libexec/rog-monitor/", text, name)
            self.assertNotIn("__ROG_MONITOR_REPO__", text, name)
            self.assertNotIn(str(REPO), text, name)
        # el auto-perfil por fuente de poder sigue siendo opt-in
        self.assertFalse((units / "rog-power-source.service").exists())
        self.assertFalse((self.prefix / "etc/udev").exists())

    def test_isolated_python_imports_only_the_system_copy(self):
        code = ("import sys; sys.path.insert(0, sys.argv[1]);"
                "import rog_monitor.power_control as pc, rog_monitor.gpu_clocks as gc;"
                "print(pc.__file__); print(gc.__file__)")
        env = {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(REPO / "src")}
        r = subprocess.run([sys.executable, "-I", "-B", "-c", code, str(self.pylib)], capture_output=True,
                           text=True, stdin=subprocess.DEVNULL, env=env, cwd=str(REPO), timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        for line in r.stdout.split():
            self.assertTrue(line.startswith(str(self.pylib)), line)


class RootScriptsDoNotTrustTheRepo(unittest.TestCase):
    def test_no_repo_lookup_in_root_scripts(self):
        for name in ROOT_SCRIPTS:
            text = (REPO / "scripts" / name).read_text()
            for bad in ("find_rog_monitor_repo", ".venv", "PYTHONPATH", "ROG_MONITOR_REPO"):
                self.assertNotIn(bad, text, f"{name}: {bad}")

    def test_guardian_unit_has_no_repo_substitution(self):
        text = (REPO / "systemd" / "rog-thermal-guardian.service").read_text()
        self.assertNotIn("__ROG_MONITOR_REPO__", text)


class PolkitPolicy(unittest.TestCase):
    """polkit/org.rogmonitor.helpers.policy: valid, only LIBEXEC helpers, no remote shortcuts."""

    POLICY = REPO / "polkit" / "org.rogmonitor.helpers.policy"
    LIBEXEC = "/usr/local/libexec/rog-monitor/"

    def actions(self):
        import xml.etree.ElementTree as ET
        root = ET.parse(self.POLICY).getroot()
        self.assertEqual(root.tag, "policyconfig")
        return root.findall("action")

    def test_every_action_points_to_an_allowlisted_helper(self):
        priv = (REPO / "desktop" / "priv.js").read_text()
        allow = set(re.findall(r"'([\w.-]+\.sh)'", priv.split("HELPERS = Object.freeze([", 1)[1].split("])", 1)[0]))
        paths = []
        for a in self.actions():
            ann = {n.get("key"): n.text for n in a.findall("annotate")}
            path = ann.get("org.freedesktop.policykit.exec.path")
            self.assertTrue(path and path.startswith(self.LIBEXEC), a.get("id"))
            name = path[len(self.LIBEXEC):]
            self.assertIn(name, allow, name)
            self.assertTrue((REPO / "scripts" / name).is_file(), name)
            paths.append(name)
        self.assertEqual(len(paths), len(set(paths)))
        self.assertNotIn("calibrate-fans.sh", paths)   # fan calibration does not change

    def test_admin_password_always_required_and_never_remote(self):
        for a in self.actions():
            d = a.find("defaults")
            self.assertEqual(d.findtext("allow_any"), "no", a.get("id"))
            self.assertEqual(d.findtext("allow_inactive"), "auth_admin", a.get("id"))
            self.assertEqual(d.findtext("allow_active"), "auth_admin_keep", a.get("id"))
            self.assertTrue(a.get("id").startswith("org.rogmonitor."))

    def test_installed_into_prefix_with_0644(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = run_installer(prefix=tmp)
            self.assertEqual(res.returncode, 0, res.stderr)
            f = Path(tmp) / "usr/share/polkit-1/actions/org.rogmonitor.helpers.policy"
            self.assertEqual(f.read_bytes(), self.POLICY.read_bytes())
            self.assertEqual(f.stat().st_mode & 0o777, 0o644)


def non_root_user():
    import pwd
    for p in pwd.getpwall():
        if p.pw_uid != 0 and p.pw_name.isidentifier():
            return p
    return None


class PasswordlessRule(unittest.TestCase):
    """--passwordless / --no-passwordless: opt-in polkit rule + rog-monitor group (prefix, no root)."""

    RULE = REPO / "polkit" / "49-rog-monitor.rules"
    REL = "etc/polkit-1/rules.d/49-rog-monitor.rules"

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.prefix = Path(self._tmp.name)
        self.user = non_root_user()
        if self.user is None:
            self.skipTest("no non-root account on this machine")

    def tearDown(self):
        self._tmp.cleanup()

    def rule(self) -> Path:
        return self.prefix / self.REL

    def test_enable_installs_rule_and_plans_group(self):
        r = run_installer("--passwordless", prefix=str(self.prefix),
                          extra_env={"SUDO_USER": self.user.pw_name})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.rule().read_bytes(), self.RULE.read_bytes())
        self.assertEqual(self.rule().stat().st_mode & 0o777, 0o644)
        # groupadd/usermod touch the live system: skipped (and printed) under a prefix
        self.assertRegex(r.stdout, r"groupadd --system rog-monitor|Group rog-monitor already exists")
        self.assertRegex(r.stdout, rf"usermod -aG rog-monitor {self.user.pw_name}|already in group")
        self.assertIn("ENABLED for " + self.user.pw_name, r.stdout)
        self.assertIn("normally works right away", r.stdout)

    def test_pkexec_uid_is_resolved_to_a_name(self):
        r = run_installer("--passwordless", prefix=str(self.prefix),
                          extra_env={"PKEXEC_UID": str(self.user.pw_uid)})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("ENABLED for " + self.user.pw_name, r.stdout)
        self.assertTrue(self.rule().is_file())

    def test_dry_run_prints_steps_and_changes_nothing(self):
        r = run_installer("--dry-run", "--passwordless", prefix=str(self.prefix),
                          extra_env={"SUDO_USER": self.user.pw_name})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(f"[dry-run] install -m 0644 {self.RULE} {self.prefix / self.REL}", r.stdout)
        self.assertIn("[dry-run, nothing changed] Passwordless helpers ENABLED", r.stdout)
        self.assertEqual(list(self.prefix.iterdir()), [])

    def test_dry_run_on_the_live_system_shows_group_steps(self):
        r = run_installer("--dry-run", "--passwordless", extra_env={"SUDO_USER": self.user.pw_name})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("[dry-run] install -m 0644", r.stdout)
        self.assertIn("/etc/polkit-1/rules.d/49-rog-monitor.rules", r.stdout)
        self.assertRegex(r.stdout, r"\[dry-run\] groupadd --system rog-monitor|Group rog-monitor already exists")

    def test_refuses_root_or_unknown_invoker_before_changing_anything(self):
        for env in ({"SUDO_USER": "root"}, {}, {"PKEXEC_UID": "0"}, {"PKEXEC_UID": "abc"},
                    {"SUDO_USER": "no-such-user-rog"}):
            r = run_installer("--passwordless", prefix=str(self.prefix), extra_env=env)
            self.assertEqual(r.returncode, 1, env)
            self.assertIn("--passwordless", r.stderr)
            self.assertEqual(list(self.prefix.iterdir()), [], env)

    def test_no_passwordless_removes_the_rule_and_keeps_the_group(self):
        self.rule().parent.mkdir(parents=True)
        self.rule().write_text("old\n")
        r = run_installer("--no-passwordless", prefix=str(self.prefix))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.rule().exists())
        self.assertIn("DISABLED", r.stdout)
        self.assertIn("groupdel rog-monitor", r.stdout)
        r = run_installer("--no-passwordless", prefix=str(self.prefix))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("were not enabled", r.stdout)

    def test_without_flag_and_without_tty_nothing_is_enabled(self):
        r = run_installer(prefix=str(self.prefix))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.rule().exists())
        self.assertIn("--passwordless", r.stdout)
        self.assertNotIn("usermod", r.stdout)

    def test_existing_rule_is_refreshed_without_a_flag(self):
        self.rule().parent.mkdir(parents=True)
        self.rule().write_text("old\n")
        r = run_installer(prefix=str(self.prefix))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.rule().read_bytes(), self.RULE.read_bytes())
        self.assertIn("stay enabled", r.stdout)
        self.assertNotIn("usermod", r.stdout)

    def test_conflicting_flags_rejected(self):
        r = run_installer("--passwordless", "--no-passwordless", prefix=str(self.prefix))
        self.assertEqual(r.returncode, 2)
        self.assertEqual(list(self.prefix.iterdir()), [])

    def run_with_tty(self, answer: str) -> tuple[int, str]:
        import pty
        master, slave = pty.openpty()
        try:
            os.write(master, answer.encode())
            env = {k: v for k, v in os.environ.items() if k not in ("SUDO_USER", "PKEXEC_UID")}
            env.update(ROG_PREFIX=str(self.prefix), SUDO_USER=self.user.pw_name)
            r = subprocess.run(["bash", str(INSTALLER)], stdin=slave, capture_output=True,
                               text=True, env=env, timeout=60)
        finally:
            os.close(slave)
            os.close(master)
        return r.returncode, r.stdout + r.stderr

    def test_tty_question_defaults_to_no(self):
        code, out = self.run_with_tty("\n")
        self.assertEqual(code, 0, out)
        self.assertIn("[y/N]", out)
        self.assertIn("without a password", out)
        self.assertFalse(self.rule().exists())

    def test_tty_question_yes_enables(self):
        code, out = self.run_with_tty("y\n")
        self.assertEqual(code, 0, out)
        self.assertTrue(self.rule().is_file())
        self.assertIn("ENABLED for " + self.user.pw_name, out)


class SafeModeUninstall(unittest.TestCase):
    """rog-monitor-safe-mode.sh uninstall contra un prefijo falso (sin root ni systemd)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.prefix = Path(self._tmp.name)
        for rel in INSTALLED_FILES + KEPT_CONFIG:
            f = self.prefix / rel
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text("x\n")
        # el asusd que instaló enable-asusd.sh apunta a /usr/local/bin
        (self.prefix / "etc/systemd/system/asusd.service").write_text(
            "[Service]\nExecStart=/usr/local/bin/asusd\n")

    def tearDown(self):
        self._tmp.cleanup()

    def run_safe(self, *args: str) -> subprocess.CompletedProcess:
        env = {k: v for k, v in os.environ.items() if k != "ROG_PREFIX"}
        env["ROG_PREFIX"] = str(self.prefix)
        return subprocess.run(["bash", str(SAFE_MODE), *args], capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, env=env, timeout=60)

    def exists(self, rel: str) -> bool:
        return (self.prefix / rel).exists()

    def test_dry_run_prints_and_changes_nothing(self):
        r = self.run_safe("uninstall", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("[dry-run] rm", r.stdout)
        for rel in INSTALLED_FILES + KEPT_CONFIG + ["etc/systemd/system/asusd.service"]:
            self.assertTrue(self.exists(rel), rel)

    def test_dry_run_needs_no_root_on_the_live_system(self):
        env = {k: v for k, v in os.environ.items() if k != "ROG_PREFIX"}
        r = subprocess.run(["bash", str(SAFE_MODE), "--dry-run", "uninstall"], capture_output=True,
                           text=True, stdin=subprocess.DEVNULL, env=env, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("DRY-RUN", r.stdout)

    def test_uninstall_removes_the_passwordless_rule(self):
        r = self.run_safe("uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.exists("etc/polkit-1/rules.d/49-rog-monitor.rules"))

    def test_uninstall_removes_everything_installed_and_keeps_config(self):
        r = self.run_safe("uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        for rel in INSTALLED_FILES + ["etc/systemd/system/asusd.service"]:
            self.assertFalse(self.exists(rel), rel)
        self.assertFalse(self.exists("usr/local/libexec/rog-monitor"))
        self.assertFalse(self.exists("usr/local/lib/rog-monitor"))
        for rel in KEPT_CONFIG:
            self.assertTrue(self.exists(rel), rel)

    def test_uninstall_is_idempotent(self):
        self.assertEqual(self.run_safe("uninstall").returncode, 0)
        r = self.run_safe("uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.run_safe("uninstall", "--purge").returncode, 0)

    def test_purge_removes_root_config(self):
        r = self.run_safe("uninstall", "--purge")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.exists("etc/rog-monitor"))
        self.assertFalse(self.exists("etc/asusd/asusd.env"))

    def test_foreign_asusd_unit_is_left_alone(self):
        unit = self.prefix / "etc/systemd/system/asusd.service"
        unit.write_text("[Service]\nExecStart=/usr/bin/asusd\n")
        self.assertEqual(self.run_safe("uninstall", "--purge").returncode, 0)
        self.assertTrue(unit.exists())
        self.assertTrue(self.exists("etc/asusd/asusd.env"))

    def test_bad_arguments(self):
        self.assertEqual(self.run_safe("nope").returncode, 2)
        self.assertEqual(self.run_safe("uninstall", "--bogus").returncode, 2)


class EnableAsusdRefusesUserOwnedSource(unittest.TestCase):
    def test_flag_exists_and_app_does_not_pass_it(self):
        text = (REPO / "scripts" / "enable-asusd.sh").read_text()
        self.assertIn("--i-understand-user-owned-source", text)
        main_js = (REPO / "desktop" / "main.js").read_text()
        self.assertNotIn("i-understand-user-owned-source", main_js)
        self.assertIn("'enable-asusd.sh', ['--yes']", main_js)

    def test_unknown_option_rejected_before_anything_else(self):
        r = subprocess.run(["bash", str(REPO / "scripts" / "enable-asusd.sh"), "--nope"],
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=30)
        self.assertEqual(r.returncode, 2)


class RootScriptsStrictMode(unittest.TestCase):
    def test_root_scripts_set_strict_mode(self):
        # -e va en los scripts lineales; los dos bucles de servicio usan -uo pipefail a propósito.
        for name in ROOT_SCRIPTS + ["calibrate-fans.sh", "rog-thermal-guardian.sh", "rog-battery-limit.sh",
                                    "enable-asusd.sh", "rog-monitor-safe-mode.sh", "rog-amdgpu.sh"]:
            text = (REPO / "scripts" / name).read_text()
            self.assertRegex(text, r"(?m)^set -(euo|uo) pipefail$", name)


if __name__ == "__main__":
    unittest.main()


class UninstallPicksTrustedSafeMode(unittest.TestCase):
    """F1-05: uninstall.sh ejecuta como root la copia root-owned instalada, nunca una del usuario."""

    def pick(self, prefix):
        fn = subprocess.run(["sed", "-n", "/^safe_mode_path()/,/^}/p", str(REPO / "scripts" / "uninstall.sh")],
                            capture_output=True, text=True, check=True).stdout
        r = subprocess.run(["bash", "-c", fn + '\nsafe_mode_path "$1"', "_", "/repo"],
                           capture_output=True, text=True, env={**os.environ, "ROG_PREFIX": prefix},
                           stdin=subprocess.DEVNULL)
        return r.stdout.strip()

    def test_user_owned_installed_copy_is_ignored(self):
        if os.geteuid() == 0:
            self.skipTest("corre como root")
        with tempfile.TemporaryDirectory() as p:
            inst = Path(p) / "usr/local/libexec/rog-monitor"
            inst.mkdir(parents=True)
            (inst / "rog-monitor-safe-mode.sh").write_text("# copia del usuario\n")
            self.assertEqual(self.pick(p), "/repo/scripts/rog-monitor-safe-mode.sh")

    def test_no_install_falls_back_to_repo(self):
        with tempfile.TemporaryDirectory() as p:
            self.assertEqual(self.pick(p), "/repo/scripts/rog-monitor-safe-mode.sh")

    def test_real_root_owned_copy_is_preferred(self):
        real = Path("/usr/local/libexec/rog-monitor/rog-monitor-safe-mode.sh")
        if not real.exists() or real.stat().st_uid != 0:
            self.skipTest("sin instalación root en este equipo")
        self.assertEqual(self.pick(""), str(real))
