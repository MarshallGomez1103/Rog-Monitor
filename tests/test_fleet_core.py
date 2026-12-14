"""Fleet sprint 1: the safe core of remote monitoring over SSH (docs/fleet/spec.md).

Each test is named after its story in the fleet plan (F-1, F-2...).
"""

import base64
import hashlib
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path

from rog_monitor import fleet

FIXTURE = Path(__file__).parent / "fixtures" / "snapshot-v1.json"


def server(**kw):
    base = {"alias": "Casa", "host": "10.0.0.5", "user": "ubuntu"}
    base.update(kw)
    return fleet.Server.from_dict(base)


class ServerValidation(unittest.TestCase):
    def test_f1_valid_server_round_trips(self):
        s = server(port=2222, identity="~/.ssh/id_ed25519", tags=["prod", "aws"])
        self.assertEqual(fleet.Server.from_dict(s.to_dict()), s)
        self.assertEqual(s.port, 2222)

    def test_defaults(self):
        s = server()
        self.assertEqual((s.port, s.identity, s.tags), (22, None, ()))

    def test_hostnames_and_ips_accepted(self):
        for host in ("srv-1.example.com", "10.0.0.5", "2001:db8::1", "my_host", "a"):
            self.assertEqual(server(host=host).host, host)

    def test_security_hosts_that_could_become_ssh_options_are_refused(self):
        for host in ("-oProxyCommand=touch /tmp/x", "a b", "a;rm -rf /", "$(id)", "a\nb",
                     "`id`", "", "x" * 254, "host:22", "user@host", "a/b"):
            with self.subTest(host=host), self.assertRaises(ValueError):
                server(host=host)

    def test_security_bad_users_are_refused(self):
        for user in ("-oX", "a b", "root;id", "", "$(id)", "x" * 33, "a@b"):
            with self.subTest(user=user), self.assertRaises(ValueError):
                server(user=user)

    def test_bad_ports_are_refused(self):
        for port in (0, 65536, -1, "22", 22.5, True):
            with self.subTest(port=port), self.assertRaises(ValueError):
                server(port=port)

    def test_alias_is_trimmed_and_limited(self):
        self.assertEqual(server(alias="  AWS db  ").alias, "AWS db")
        for alias in ("", "   ", "x" * 65, "a\nb"):
            with self.subTest(alias=alias), self.assertRaises(ValueError):
                server(alias=alias)

    def test_identity_must_not_look_like_an_option(self):
        with self.assertRaises(ValueError):
            server(identity="-oProxyCommand=x")
        with self.assertRaises(ValueError):
            server(identity="key\nx")

    def test_no_password_field_is_ever_kept(self):
        s = fleet.Server.from_dict({"alias": "A", "host": "h", "user": "u", "password": "hunter2"})
        self.assertNotIn("password", json.dumps(s.to_dict()))


class FleetFile(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / "fleet.json"

    def tearDown(self):
        self.dir.cleanup()

    def test_missing_file_is_an_empty_fleet(self):
        self.assertEqual(fleet.load(self.path), [])

    def test_save_then_load(self):
        servers = [server(), server(alias="AWS", host="ec2.example.com", user="admin")]
        fleet.save(servers, self.path)
        self.assertEqual(fleet.load(self.path), servers)

    @unittest.skipIf(os.name == "nt", "POSIX modes")
    def test_security_fleet_file_is_private(self):
        fleet.save([server()], self.path)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

    def test_duplicate_aliases_are_refused(self):
        with self.assertRaises(ValueError):
            fleet.save([server(), server(host="other")], self.path)

    def test_broken_entries_are_skipped_not_fatal(self):
        self.path.write_text(json.dumps({"version": 1, "servers": [
            {"alias": "ok", "host": "h", "user": "u"},
            {"alias": "bad", "host": "-oX", "user": "u"},
            "nonsense"]}))
        self.assertEqual([s.alias for s in fleet.load(self.path)], ["ok"])

    def test_corrupt_file_is_an_empty_fleet(self):
        self.path.write_text("{not json")
        self.assertEqual(fleet.load(self.path), [])


class SshCommand(unittest.TestCase):
    def argv(self, s=None):
        return fleet.ssh_argv(s or server(), known_hosts="/kh", remote=["python3", "x.pyz"])

    def opts(self, argv):
        return {argv[i + 1].split("=", 1)[0]: argv[i + 1].split("=", 1)[1]
                for i, a in enumerate(argv) if a == "-o"}

    def test_f3_never_asks_for_a_password(self):
        o = self.opts(self.argv())
        self.assertEqual(o["BatchMode"], "yes")
        self.assertEqual(o["PasswordAuthentication"], "no")
        self.assertEqual(o["KbdInteractiveAuthentication"], "no")

    def test_f2_host_key_is_checked_strictly_against_our_file(self):
        o = self.opts(self.argv())
        self.assertEqual(o["StrictHostKeyChecking"], "yes")
        self.assertEqual(o["UserKnownHostsFile"], "/kh")
        self.assertEqual(o["UpdateHostKeys"], "no")

    def test_security_host_comes_after_double_dash_and_command_is_fixed(self):
        argv = self.argv()
        i = argv.index("--")
        self.assertEqual(argv[i + 1:], ["10.0.0.5", "python3 x.pyz"])
        self.assertEqual(argv[argv.index("-l") + 1], "ubuntu")
        self.assertEqual(argv[argv.index("-p") + 1], "22")

    def test_security_no_forwarding(self):
        o = self.opts(self.argv())
        for k in ("ForwardAgent", "ForwardX11", "ClearAllForwardings"):
            self.assertIn(k, o)
        self.assertEqual(o["ForwardAgent"], "no")
        self.assertEqual(o["ClearAllForwardings"], "yes")

    def test_identity_is_used_alone_when_given(self):
        argv = self.argv(server(identity="/k/id_ed25519"))
        self.assertEqual(argv[argv.index("-i") + 1], "/k/id_ed25519")
        self.assertEqual(self.opts(argv)["IdentitiesOnly"], "yes")
        self.assertNotIn("-i", self.argv())

    def test_remote_words_are_quoted_for_the_remote_shell(self):
        argv = fleet.ssh_argv(server(), known_hosts="/kh", remote=["echo", "a b", "$(id)"])
        self.assertEqual(argv[-1], "echo 'a b' '$(id)'")

    def test_known_hosts_path_with_spaces_is_quoted(self):
        argv = fleet.ssh_argv(server(), known_hosts="/a b/kh", remote=["true"])
        self.assertIn('UserKnownHostsFile="/a b/kh"', argv)


class SshErrors(unittest.TestCase):
    def test_f2_changed_host_key_stops_and_warns(self):
        err = ("@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n"
               "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n"
               "Host key verification failed.\n")
        self.assertEqual(fleet.classify_error(255, err), "host_key_changed")
        self.assertFalse(fleet.should_retry("host_key_changed"))

    def test_f1_unknown_host_key_asks_the_user(self):
        err = "No ED25519 host key is known for 10.0.0.5 and you have requested strict checking.\nHost key verification failed.\n"
        self.assertEqual(fleet.classify_error(255, err), "host_key_unknown")
        self.assertFalse(fleet.should_retry("host_key_unknown"))

    def test_f3_password_only_server_explains_keys(self):
        err = "ubuntu@10.0.0.5: Permission denied (publickey,password).\n"
        self.assertEqual(fleet.classify_error(255, err), "auth_failed")
        self.assertFalse(fleet.should_retry("auth_failed"))

    def test_network_errors_are_retried(self):
        for err in ("ssh: connect to host 10.0.0.5 port 22: Connection refused",
                    "ssh: connect to host 10.0.0.5 port 22: Connection timed out",
                    "ssh: Could not resolve hostname nope: Name or service not known",
                    "Connection to 10.0.0.5 closed by remote host.",
                    "client_loop: send disconnect: Broken pipe"):
            with self.subTest(err=err):
                self.assertEqual(fleet.classify_error(255, err), "unreachable")
                self.assertTrue(fleet.should_retry("unreachable"))

    def test_remote_without_python(self):
        self.assertEqual(fleet.classify_error(127, "bash: python3: command not found"), "no_python")

    def test_f9_backoff_grows_and_caps(self):
        delays = [fleet.backoff(n) for n in range(12)]
        self.assertEqual(delays[:4], [2, 4, 8, 16])
        self.assertEqual(max(delays), 300)
        self.assertEqual(delays, sorted(delays))


class HostKeys(unittest.TestCase):
    KEY = base64.b64encode(b"\x00\x00\x00\x0bssh-ed25519" + b"\x00\x00\x00\x20" + bytes(range(32))).decode()

    def test_f1_fingerprint_is_openssh_sha256(self):
        raw = base64.b64decode(self.KEY)
        want = "SHA256:" + base64.b64encode(hashlib.sha256(raw).digest()).decode().rstrip("=")
        keys = fleet.parse_keyscan(f"# 10.0.0.5:22 SSH-2.0-OpenSSH_9.6\n10.0.0.5 ssh-ed25519 {self.KEY}\n")
        self.assertEqual(keys, [("ssh-ed25519", self.KEY, want)])

    def test_keyscan_ignores_garbage_and_unknown_types(self):
        out = f"junk\n10.0.0.5 ssh-evil {self.KEY}\n10.0.0.5 ssh-ed25519 !!notbase64\n"
        self.assertEqual(fleet.parse_keyscan(out), [])

    def test_accepting_a_key_writes_the_known_hosts_line(self):
        with tempfile.TemporaryDirectory() as d:
            kh = Path(d) / "fleet_known_hosts"
            fleet.accept_host_key(server(), "ssh-ed25519", self.KEY, kh)
            fleet.accept_host_key(server(port=2222), "ssh-ed25519", self.KEY, kh)
            lines = kh.read_text().splitlines()
            self.assertEqual(lines, [f"10.0.0.5 ssh-ed25519 {self.KEY}",
                                     f"[10.0.0.5]:2222 ssh-ed25519 {self.KEY}"])
            fleet.accept_host_key(server(), "ssh-ed25519", self.KEY, kh)  # no duplicate
            self.assertEqual(len(kh.read_text().splitlines()), 2)

    def test_security_accept_refuses_bad_key_text(self):
        with tempfile.TemporaryDirectory() as d:
            kh = Path(d) / "kh"
            for kind, key in (("ssh-ed25519", "AAA\nevil host key"), ("ssh-evil", self.KEY),
                              ("ssh-ed25519", "not base64!")):
                with self.subTest(kind=kind), self.assertRaises(ValueError):
                    fleet.accept_host_key(server(), kind, key, kh)
            self.assertFalse(kh.exists())

    def test_forget_removes_only_that_host(self):
        with tempfile.TemporaryDirectory() as d:
            kh = Path(d) / "kh"
            fleet.accept_host_key(server(), "ssh-ed25519", self.KEY, kh)
            fleet.accept_host_key(server(host="other"), "ssh-ed25519", self.KEY, kh)
            fleet.forget_host_key(server(), kh)
            self.assertEqual(kh.read_text().splitlines(), [f"other ssh-ed25519 {self.KEY}"])


class Stream(unittest.TestCase):
    def setUp(self):
        self.snap = json.loads(FIXTURE.read_text())

    def test_f4_a_good_line_becomes_a_card(self):
        card = fleet.card(fleet.parse_line(json.dumps(self.snap)))
        self.assertEqual(card["cpu"], 3.4)
        self.assertEqual(card["ram"], 40)
        self.assertEqual(card["disk"], max(d["percent"] for d in self.snap["sys"]["disks"]))
        self.assertEqual(card["temp"], 69.0)
        self.assertAlmostEqual(card["uptime_h"], 1.0, places=1)
        self.assertEqual(card["model"], "13th Gen Intel(R) Core(TM) i7-13650HX")

    def test_card_survives_missing_sections(self):
        card = fleet.card({"schema": 1})
        self.assertIsNone(card["cpu"])
        self.assertIsNone(card["disk"])

    def test_security_untrusted_lines_are_refused(self):
        bad = ["", "not json", "[]", json.dumps({"schema": 2}),
               '{"schema": 1, "cpu": {"usage": NaN}}', '{"schema": 1, "x": Infinity}',
               "{" * 5000, json.dumps({"schema": 1, "pad": "x" * (fleet.MAX_LINE + 1)})]
        for line in bad:
            with self.subTest(line=line[:40]), self.assertRaises(ValueError):
                fleet.parse_line(line)

    def test_security_strings_are_cleaned_for_the_terminal(self):
        snap = {"schema": 1, "cpu": {"model": "Evil\x1b]0;pwned\x07CPU" + "x" * 300}}
        model = fleet.card(fleet.parse_line(json.dumps(snap)))["model"]
        self.assertNotIn("\x1b", model)
        self.assertNotIn("\x07", model)
        self.assertLessEqual(len(model), 80)

    def test_card_values_are_numbers_or_none(self):
        snap = {"schema": 1, "cpu": {"usage": "99"}, "sys": {"ram_percent": True, "disks": [{"percent": "x"}]}}
        card = fleet.card(fleet.parse_line(json.dumps(snap)))
        self.assertIsNone(card["cpu"])
        self.assertIsNone(card["ram"])
        self.assertIsNone(card["disk"])


if __name__ == "__main__":
    unittest.main()


class BasicMode(unittest.TestCase):
    """The sh + /proc mode for servers without Python 3.10+ (story F-5)."""

    @unittest.skipUnless(os.name == "posix" and Path("/proc/stat").exists(), "needs Linux /proc")
    def test_f5_basic_script_prints_valid_cards(self):
        import shlex
        import subprocess
        from rog_monitor import fleet_basic
        proc = subprocess.Popen(["sh", "-c", shlex.join(fleet_basic.command(0.5))],
                                stdout=subprocess.PIPE, text=True)
        try:
            line = proc.stdout.readline()
        finally:
            proc.kill()
            proc.wait()
        snap = fleet.parse_line(line.strip())
        self.assertEqual(snap["mode"], "basic")
        c = fleet.card(snap)
        for key in ("cpu", "ram", "load", "uptime_h"):
            self.assertIsInstance(c[key], (int, float), key)
        self.assertLess(len(line), 4096)

    def test_basic_interval_is_clamped_and_the_only_argument(self):
        from rog_monitor import fleet_basic
        argv = fleet_basic.command(0.01)
        self.assertEqual(argv[:2], ["sh", "-c"])
        self.assertEqual(argv[3:], ["rog-basic", "0.5"])
        self.assertEqual(fleet_basic.command(1e9)[-1], "60")
