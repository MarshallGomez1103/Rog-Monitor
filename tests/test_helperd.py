"""scripts/rog-helperd.py: the resident root helper (socket activated, polkit checked)."""

import importlib.util
import json
import os
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "rog-helperd.py"


def load():
    spec = importlib.util.spec_from_file_location("rog_helperd", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


hd = load()
ME = os.geteuid() if hasattr(os, "geteuid") else 0
LINUX = unittest.skipUnless(sys.platform.startswith("linux"), "SO_PEERCRED, /proc and POSIX modes are Linux")


class Result:
    def __init__(self, code, out=b"", err=b""):
        self.returncode, self.stdout, self.stderr = code, out, err


class Recorder:
    """Fake subprocess.run: pkcheck answers `auth`, helpers echo their argv."""

    def __init__(self, auth=0):
        self.auth = auth
        self.calls = []

    def __call__(self, argv, **kw):
        self.calls.append((argv, kw))
        if argv[0].endswith("pkcheck"):
            return Result(self.auth)
        return Result(0, (" ".join(argv[1:]) + "\n").encode())


def fake_libexec(base, mode=0o755):
    lib = Path(base) / "libexec"
    lib.mkdir(parents=True, exist_ok=True)
    for name in hd.HELPERS:
        p = lib / name
        p.write_text("#!/bin/sh\necho \"$@\"\n")
        p.chmod(mode)
    return lib


class ParseRequest(unittest.TestCase):
    def test_accepts_only_the_three_helpers_with_string_args(self):
        self.assertEqual(hd.parse_request(b'{"helper":"rog-ctl.sh","args":["battery-limit","80"]}'),
                         ("rog-ctl.sh", ["battery-limit", "80"]))
        for raw in [b'{"helper":"calibrate-fans.sh"}', b'{"helper":"rog-monitor-safe-mode.sh","args":["uninstall"]}',
                    b'{"helper":"../bin/sh"}', b'{"helper":"rog-ctl.sh","args":[1]}',
                    b'{"helper":"rog-ctl.sh","args":["a\\u0000b"]}', b'{"helper":"rog-ctl.sh","args":"x"}',
                    b'[1]', b'nope', b'{"helper":"rog-ctl.sh","args":' + json.dumps(["x"] * 33).encode() + b'}',
                    b'{"helper":"rog-ctl.sh","args":["' + b"a" * 600 + b'"]}', b"x" * (hd.MAX_REQUEST + 1)]:
            with self.assertRaises(ValueError, msg=raw[:60]):
                hd.parse_request(raw)

    def test_the_set_matches_the_polkit_policy_keep_actions_and_the_clients(self):
        policy = (REPO / "polkit" / "org.rogmonitor.helpers.policy").read_text()
        for name, (action, _t) in hd.HELPERS.items():
            self.assertIn(f'id="{action}"', policy)
            self.assertIn(f"/usr/local/libexec/rog-monitor/{name}<", policy)
        self.assertNotIn("calibrate-fans.sh", hd.HELPERS)
        js = (REPO / "desktop" / "helper-client.js").read_text()
        rs = (REPO / "desktop" / "src-tauri" / "src" / "helperd.rs").read_text()
        for name in hd.HELPERS:
            self.assertIn(f"'{name}'", js)
            self.assertIn(f'"{name}"', rs)


@LINUX
class HelperPath(unittest.TestCase):
    def test_owner_and_permissions(self):
        with tempfile.TemporaryDirectory() as d:
            lib = fake_libexec(d)
            self.assertEqual(hd.helper_path("rog-ctl.sh", str(lib), ME), str(lib / "rog-ctl.sh"))
            self.assertIsNone(hd.helper_path("rog-ctl.sh", str(lib), ME + 1))   # wrong owner
            (lib / "rog-ctl.sh").chmod(0o775)
            self.assertIsNone(hd.helper_path("rog-ctl.sh", str(lib), ME))       # group-writable
            (lib / "rog-ctl.sh").chmod(0o644)
            self.assertIsNone(hd.helper_path("rog-ctl.sh", str(lib), ME))       # not executable
            (lib / "apply-gpu-clocks.sh").unlink()
            os.symlink("/bin/sh", lib / "apply-gpu-clocks.sh")
            self.assertIsNone(hd.helper_path("apply-gpu-clocks.sh", str(lib), ME))  # symlink
            self.assertIsNone(hd.helper_path("apply-power-control.sh", str(Path(d) / "none"), ME))


@LINUX
class StartTime(unittest.TestCase):
    def test_parses_field_22_even_with_spaces_and_parens_in_comm(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "42"
            p.mkdir()
            fields = ["S"] + [str(i) for i in range(4, 22)] + ["98765"] + ["0"] * 30
            (p / "stat").write_text("42 (a b) (c)) " + " ".join(fields) + "\n")
            self.assertEqual(hd.start_time(42, d), 98765)

    def test_real_process(self):
        self.assertGreater(hd.start_time(os.getpid()), 0)


@LINUX
class Handle(unittest.TestCase):
    def run_handle(self, raw, auth=0, policy=True):
        d = tempfile.mkdtemp()
        lib = fake_libexec(d)
        pol = Path(d) / "policy"
        if policy:
            pol.write_text("x")
        rec = Recorder(auth)
        reply = hd.handle(raw, os.getpid(), ME, libexec=str(lib), policy=str(pol), pkcheck="/usr/bin/pkcheck",
                          runner=rec, owner=ME)
        return reply, rec, lib

    def test_authorized_runs_the_helper_with_a_fixed_env(self):
        reply, rec, lib = self.run_handle(b'{"helper":"rog-ctl.sh","args":["battery-limit","80"]}')
        self.assertEqual(reply, {"ok": True, "code": 0, "out": "battery-limit 80", "err": ""})
        (pk, pkkw), (run, kw) = rec.calls
        start = hd.start_time(os.getpid())
        self.assertEqual(pk, ["/usr/bin/pkcheck", "--action-id", "org.rogmonitor.ctl", "--process",
                              f"{os.getpid()},{start},{ME}", "--allow-user-interaction",
                              "--detail", "program", str(lib / "rog-ctl.sh")])
        self.assertEqual(run, [str(lib / "rog-ctl.sh"), "battery-limit", "80"])
        self.assertEqual(set(kw["env"]), {"PATH", "LANG", "PKEXEC_UID"})
        self.assertEqual(kw["env"]["PKEXEC_UID"], str(ME))
        self.assertIs(kw["stdin"], subprocess.DEVNULL)

    def test_without_the_policy_it_asks_for_pkexecs_generic_action(self):
        _reply, rec, _lib = self.run_handle(b'{"helper":"apply-power-control.sh","args":[]}', policy=False)
        self.assertEqual(rec.calls[0][0][2], "org.freedesktop.policykit.exec")

    def test_a_polkit_no_never_runs_the_helper(self):
        for code, reason in [(1, "not_authorized"), (2, "no_agent"), (3, "dismissed"), (127, "error")]:
            reply, rec, _lib = self.run_handle(b'{"helper":"rog-ctl.sh","args":["smart-summary"]}', auth=code)
            self.assertEqual(reply["denied"], reason)
            self.assertFalse(reply["ok"])
            self.assertEqual(len(rec.calls), 1, "only pkcheck ran")

    def test_bad_request_or_missing_helper_never_asks_polkit(self):
        reply, rec, _lib = self.run_handle(b'{"helper":"calibrate-fans.sh"}')
        self.assertFalse(reply["ok"])
        self.assertEqual(rec.calls, [])
        rec = Recorder()
        reply = hd.handle(b'{"helper":"rog-ctl.sh"}', os.getpid(), ME, libexec="/nonexistent", runner=rec, owner=ME)
        self.assertIn("not installed", reply["err"])
        self.assertEqual(rec.calls, [])

    def test_smart_json_maps_to_ctl_action_and_rejects_bad_requests_or_non_root(self):
        reply, rec, lib = self.run_handle(b'{"helper":"rog-ctl.sh","args":["smart-json","/dev/nvme0n1"]}')
        self.assertEqual(reply, {"ok": True, "code": 0, "out": "smart-json /dev/nvme0n1", "err": ""})
        (pk, _pkkw), (run, _kw) = rec.calls
        self.assertIn("org.rogmonitor.ctl", pk)
        self.assertEqual(run, [str(lib / "rog-ctl.sh"), "smart-json", "/dev/nvme0n1"])

        with tempfile.TemporaryDirectory() as d:
            lib = fake_libexec(d)
            pol = Path(d) / "policy"
            pol.write_text("x")
            for bad_raw in (
                b'{"helper":"smartctl","args":["-j","-a","/dev/nvme0n1"]}',
                b'{"helper":"rog-ctl.sh","args":["smart-json","/dev/nvme0n1\\u0000"]}',
                b'{"helper":"rog-ctl.sh","args":["smart-json","' + b"a" * (hd.MAX_ARG_LEN + 1) + b'"]}',
            ):
                rec = Recorder()
                bad_reply = hd.handle(bad_raw, os.getpid(), ME, libexec=str(lib), policy=str(pol),
                                      pkcheck="/usr/bin/pkcheck", runner=rec, owner=ME)
                self.assertFalse(bad_reply["ok"])
                self.assertEqual(rec.calls, [])

            # Non-root helper ownership must be rejected before polkit
            rec = Recorder()
            non_root = hd.handle(b'{"helper":"rog-ctl.sh","args":["smart-json","/dev/nvme0n1"]}',
                                 os.getpid(), ME, libexec=str(lib), policy=str(pol),
                                 pkcheck="/usr/bin/pkcheck", runner=rec, owner=ME + 1)
            self.assertFalse(non_root["ok"])
            self.assertIn("not installed", non_root["err"])
            self.assertEqual(rec.calls, [])


class RogCtlSmartValidation(unittest.TestCase):
    """Validate scripts/rog-ctl.sh smart-json device allow-list directly in bash."""

    CTL = REPO / "scripts" / "rog-ctl.sh"

    def _run_ctl(self, *args):
        harness = (
            'id() { echo 0; }\n'
            'exec() { "$@"; }\n'
            'smartctl() { printf "SMARTCTL:%s\\n" "$*"; }\n'
            'source "$1" "${@:2}"\n'
        )
        return subprocess.run(
            ["bash", "-c", harness, "_", str(self.CTL), *args],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=5,
        )

    def test_accepts_valid_nvme_and_sata_devices(self):
        for dev in ("/dev/nvme0n1", "/dev/nvme1n2", "/dev/sda", "/dev/sdab"):
            with self.subTest(dev=dev):
                res = self._run_ctl("smart-json", dev)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertEqual(res.stdout.strip(), f"SMARTCTL:-j -a {dev}")

    def test_rejects_traversal_non_block_and_injection_devices(self):
        bad_devs = (
            "",
            "../",
            "/dev/../etc/passwd",
            "/etc/passwd",
            "/dev/null",
            "/dev/zero",
            "/dev/tty",
            "/tmp/nvme0n1",
            "/dev/nvme0n1p1",
            "/dev/loop0",
            "sda",
            "/dev/sda; id",
        )
        for dev in bad_devs:
            with self.subTest(dev=dev):
                res = self._run_ctl("smart-json", dev)
                self.assertEqual(res.returncode, 2)
                self.assertNotIn("SMARTCTL:", res.stdout)
                self.assertIn("dispositivo no permitido", res.stderr)


class DaemonCase(unittest.TestCase):
    """The real daemon in --test mode: a fake pkcheck, fake helpers, a real Unix socket."""

    def start(self, auth_code):
        d = tempfile.mkdtemp()
        fake_libexec(d)
        pk = Path(d) / "pkcheck"
        pk.write_text(f"#!/bin/sh\necho \"$@\" >> '{d}/pkcheck.log'\nexit {auth_code}\n")
        pk.chmod(0o755)
        (Path(d) / "policy").write_text("x")
        proc = subprocess.Popen([sys.executable, "-I", str(SCRIPT), "--test", d],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        sock = Path(d) / "helper.sock"
        for _ in range(100):
            if sock.exists():
                break
            time.sleep(0.05)
        def stop():
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=10)
        self.addCleanup(stop)
        return d, proc, str(sock)

    def ask(self, sock_path, req):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.connect(sock_path)
            s.sendall((json.dumps(req) + "\n").encode())
            data = b""
            while not data.endswith(b"\n"):
                chunk = s.recv(4096)
                if not chunk:
                    break
                data += chunk
        return json.loads(data)


@LINUX
class EndToEnd(DaemonCase):
    def test_round_trip_polkit_subject_and_idle_exit(self):
        d, proc, sock = self.start(0)
        self.assertEqual(stat.S_IMODE(os.stat(sock).st_mode), 0o666)
        reply = self.ask(sock, {"helper": "rog-ctl.sh", "args": ["amdgpu", "perf-level", "card0", "low"]})
        self.assertEqual(reply["out"], "amdgpu perf-level card0 low")
        log = (Path(d) / "pkcheck.log").read_text()
        self.assertIn(f"--process {os.getpid()},", log)       # the caller, not the daemon
        self.assertIn("--action-id org.rogmonitor.ctl", log)
        self.assertIn("--detail program", log)
        self.assertEqual(proc.wait(timeout=30), 0)            # exits by itself when idle

    def test_denied_and_garbage(self):
        _d, _proc, sock = self.start(3)
        self.assertEqual(self.ask(sock, {"helper": "rog-ctl.sh", "args": ["smart-summary"]})["denied"], "dismissed")
        self.assertFalse(self.ask(sock, {"helper": "/bin/sh", "args": []})["ok"])


@LINUX
class PythonClient(DaemonCase):
    """rog_monitor.helper_client (the TUI) against the real daemon."""

    def test_round_trip_and_fallbacks(self):
        from rog_monitor import helper_client as hcl
        _d, _proc, sock = self.start(0)
        self.assertTrue(hcl.available("rog-ctl.sh", ["battery-limit", 80], sock))
        self.assertEqual(hcl.request("rog-ctl.sh", ["battery-limit", 80], 5, sock), (True, "battery-limit 80"))
        self.assertFalse(hcl.available("rog-ctl.sh", ["fans-restart"], sock))      # fans stay on pkexec
        self.assertIsNone(hcl.request("rog-ctl.sh", ["fans-restart"], 5, sock))
        self.assertIsNone(hcl.request("rog-ctl.sh", ["smart-summary"], 5, sock + ".missing"))
        self.assertEqual(hcl.split_pkexec(["/usr/bin/pkexec", "/usr/local/libexec/rog-monitor/rog-ctl.sh", "x", 1]),
                         ("rog-ctl.sh", ["x", "1"]))
        self.assertIsNone(hcl.split_pkexec(["/usr/bin/pkexec", "/tmp/rog-ctl.sh"]))
        self.assertIsNone(hcl.split_pkexec(["busctl", "x"]))

    def test_denied(self):
        from rog_monitor import helper_client as hcl
        _d, _proc, sock = self.start(1)
        ok, text = hcl.request("apply-power-control.sh", ["pl1=80"], 5, sock)
        self.assertFalse(ok)
        self.assertIn("not_authorized", text)


class Packaging(unittest.TestCase):
    def test_units_installer_and_uninstaller(self):
        sock = (REPO / "systemd" / "rog-monitor-helper.socket").read_text()
        svc = (REPO / "systemd" / "rog-monitor-helper.service").read_text()
        self.assertIn("ListenStream=/run/rog-monitor/helper.sock", sock)
        self.assertIn("SocketMode=0666", sock)
        self.assertIn("ExecStart=/usr/bin/python3 -I -S /usr/local/libexec/rog-monitor/rog-helperd.py", svc)
        self.assertIn(hd.SOCKET_PATH, sock)
        inst = (REPO / "scripts" / "install-system.sh").read_text()
        self.assertIn("rog-helperd.py", inst)
        self.assertIn("systemctl enable --now rog-monitor-helper.socket", inst)
        safe = (REPO / "scripts" / "rog-monitor-safe-mode.sh").read_text()
        self.assertIn("rog-monitor-helper.socket", safe)
        self.assertIn('"$P/etc/systemd/system/rog-monitor-helper.service"', safe)


if __name__ == "__main__":
    unittest.main()
