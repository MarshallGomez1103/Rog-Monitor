"""Deterministic seeded fuzz tests for scripts/rog-helperd.py and helper validation paths.

Pure standard library, no root required, and no real /run sockets touched.
Every rejected input must fail with a structured error or ValueError without
raising an unhandled Exception or invoking any subprocess.
"""

from __future__ import annotations

import importlib.util
import json
import os
import random
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import amdgpu_ctl, gpu_clocks, helper_client, power_control, tui_settings

REPO = Path(__file__).resolve().parent.parent
HELPERD_SCRIPT = REPO / "scripts" / "rog-helperd.py"

SEED = 20261215
CASES_PER_FAMILY = 320
ME = os.geteuid() if hasattr(os, "geteuid") else 0
LINUX = unittest.skipUnless(sys.platform.startswith("linux"), "SO_PEERCRED and /proc require Linux")

SHELL_METACHARS = (
    ";",
    "|",
    "||",
    "&&",
    "$(id)",
    "${IFS}",
    "`id`",
    "> /tmp/x",
    "< /etc/passwd",
    "\n",
    "\r",
    " ' ",
    ' " ',
    "\\",
)

TRAVERSALS = (
    "../",
    "../../",
    "..\\",
    "../bin/sh",
    "../../usr/bin/id",
    "rog-ctl.sh/../../sh",
    "/usr/local/libexec/rog-monitor/rog-ctl.sh",
    "./rog-ctl.sh",
    "%2e%2e%2f",
)

PROFILE_ENTRY = {
    "controls": [
        {"key": "pl1", "attr": "ppt_pl1_spl", "min": 28, "max": 140},
        {"key": "pl2", "attr": "ppt_pl2_sppt", "min": 28, "max": 175},
        {"key": "dynamic_boost", "attr": "nv_dynamic_boost", "min": 5, "max": 25},
        {"key": "thermal_target", "attr": "nv_temp_target", "min": 75, "max": 87},
        {"key": "base_clock_offset", "attr": None, "min": -200, "max": 200},
        {"key": "mem_clock_offset", "attr": None, "min": -500, "max": 1000},
    ]
}


def _load_helperd():
    spec = importlib.util.spec_from_file_location("rog_helperd_fuzz_target", HELPERD_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


hd = _load_helperd()


class _FakeResult:
    def __init__(self, code=0, out=b"", err=b""):
        self.returncode = code
        self.stdout = out
        self.stderr = err


class _RecordingRunner:
    """In-memory subprocess.run replacement recording every call."""

    def __init__(self, auth=0):
        self.auth = auth
        self.calls = []

    def __call__(self, argv, **kwargs):
        self.calls.append((list(argv), dict(kwargs)))
        if argv and str(argv[0]).endswith("pkcheck"):
            return _FakeResult(self.auth)
        return _FakeResult(0, b"ok\n", b"")


class _ChunkedConn:
    """In-memory socket-like stream delivering bytes in deterministic chunks."""

    def __init__(self, payload: bytes, chunk_sizes: list[int]):
        self._buf = payload
        self._pos = 0
        self._chunks = list(chunk_sizes)
        self._idx = 0

    def recv(self, max_bytes: int) -> bytes:
        if self._pos >= len(self._buf):
            return b""
        step = self._chunks[self._idx % len(self._chunks)] if self._chunks else max_bytes
        self._idx += 1
        n = max(1, min(max_bytes, step))
        out = self._buf[self._pos : self._pos + n]
        self._pos += len(out)
        return out


def _make_fake_libexec(base: Path, mode: int = 0o755) -> Path:
    lib = base / "libexec"
    lib.mkdir(parents=True, exist_ok=True)
    for name in hd.HELPERS:
        p = lib / name
        p.write_text("#!/bin/sh\nexit 0\n")
        p.chmod(mode)
    return lib


def _rand_ascii(rng: random.Random, lo: int = 1, hi: int = 24) -> str:
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789_-./:;|$`'\""
    n = rng.randint(lo, hi)
    return "".join(rng.choice(alphabet) for _ in range(n))


def _assert_structured_error(testcase: unittest.TestCase, reply: dict, ctx: str):
    testcase.assertIsInstance(reply, dict, ctx)
    testcase.assertFalse(reply.get("ok"), ctx)
    testcase.assertEqual(reply.get("denied"), "error", ctx)
    testcase.assertIsInstance(reply.get("err"), str, ctx)
    testcase.assertTrue(reply.get("err"), ctx)
    json.dumps(reply)


class TestHelperdFramingFuzz(unittest.TestCase):
    """Fuzz framing, chunk boundaries, MAX_REQUEST, MAX_ARGS, and MAX_ARG_LEN."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.lib = _make_fake_libexec(base)
        self.pol = base / "policy"
        self.pol.write_text("x")

    def test_framing_and_oversized_payloads(self):
        rng = random.Random(SEED + 1)
        for i in range(CASES_PER_FAMILY):
            rec = _RecordingRunner()
            mode = i % 6
            if mode == 0:
                # Oversized line without newline (> MAX_REQUEST)
                extra = rng.randint(1, 32768)
                payload = b'{"helper":"rog-ctl.sh","args":["' + (b"a" * (hd.MAX_REQUEST + extra)) + b'"]}'
                chunks = [rng.choice([1, 7, 64, 512, 4096, 8192]) for _ in range(4)]
                raw = hd.read_line(_ChunkedConn(payload, chunks))
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode0 case={i}")
                self.assertEqual(rec.calls, [], f"mode0 case={i}")
            elif mode == 1:
                # Empty / whitespace / CRLF / immediate EOF streams
                payload = rng.choice([b"", b"\n", b"\r\n", b"   \n", b"\t\r\n"])
                raw = hd.read_line(_ChunkedConn(payload, [1, 2]))
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode1 case={i}")
                self.assertEqual(rec.calls, [], f"mode1 case={i}")
            elif mode == 2:
                # Too many args (> MAX_ARGS)
                count = rng.randint(hd.MAX_ARGS + 1, hd.MAX_ARGS + 64)
                payload = json.dumps({"helper": "rog-ctl.sh", "args": ["x"] * count}).encode("utf-8") + b"\n"
                raw = hd.read_line(_ChunkedConn(payload, [17, 128, 4096]))
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode2 case={i}")
                self.assertEqual(rec.calls, [], f"mode2 case={i}")
            elif mode == 3:
                # Single arg longer than MAX_ARG_LEN
                length = rng.randint(hd.MAX_ARG_LEN + 1, hd.MAX_ARG_LEN + 1024)
                payload = json.dumps({"helper": "apply-power-control.sh", "args": ["a" * length]}).encode("utf-8")
                raw = hd.read_line(_ChunkedConn(payload, [33, 512]))
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode3 case={i}")
                self.assertEqual(rec.calls, [], f"mode3 case={i}")
            elif mode == 4:
                # Exact MAX_REQUEST + 1 boundary with valid JSON padding
                pad_len = hd.MAX_REQUEST + 1 - len('{"helper":"rog-ctl.sh","args":[],"p":""}')
                payload = ('{"helper":"rog-ctl.sh","args":[],"p":"' + ("p" * pad_len) + '"}').encode("utf-8")
                self.assertEqual(len(payload), hd.MAX_REQUEST + 1)
                raw = hd.read_line(_ChunkedConn(payload + b"\n", [4096]))
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode4 case={i}")
                self.assertEqual(rec.calls, [], f"mode4 case={i}")
            else:
                # First line is bad; trailing second line must never be merged or executed
                line1 = b'{"helper":"bad-helper.sh","args":[]}'
                line2 = b'{"helper":"rog-ctl.sh","args":["smart-summary"]}'
                junk = b"Z" * rng.randint(10, 8192)
                raw = hd.read_line(_ChunkedConn(line1 + b"\n" + line2 + b"\n" + junk, [3, 19, 256]))
                self.assertEqual(raw, line1)
                reply = hd.handle(
                    raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
                )
                _assert_structured_error(self, reply, f"mode5 case={i}")
                self.assertEqual(rec.calls, [], f"mode5 case={i}")

    @LINUX
    def test_socketpair_serve_one_rejects_oversized_and_malformed_without_subprocess(self):
        rec = _RecordingRunner()
        srv = hd.Server(None, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME)
        for payload in (
            b"not-json\n",
            b'["array"]\n',
            b'{"helper":"../bin/sh","args":[]}\n',
            b"A" * (hd.MAX_REQUEST + 100) + b"\n",
        ):
            srv_sock, cli_sock = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                cli_sock.sendall(payload)
                cli_sock.shutdown(socket.SHUT_WR)
                srv.slots.acquire()
                srv.active += 1
                srv.serve_one(srv_sock)
                data = b""
                while not data.endswith(b"\n"):
                    chunk = cli_sock.recv(4096)
                    if not chunk:
                        break
                    data += chunk
                reply = json.loads(data.decode("utf-8"))
                _assert_structured_error(self, reply, repr(payload[:32]))
            finally:
                cli_sock.close()
                srv_sock.close()
        self.assertEqual(rec.calls, [])


class TestHelperdJsonAndPayloadFuzz(unittest.TestCase):
    """Fuzz malformed JSON, invalid UTF-8, non-dict payloads, and type confusion."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.lib = _make_fake_libexec(base)
        self.pol = base / "policy"
        self.pol.write_text("x")

    def test_malformed_json_and_non_dict_payloads(self):
        rng = random.Random(SEED + 2)
        non_dicts = [
            [],
            [1, 2, 3],
            ["rog-ctl.sh"],
            0,
            -1,
            10**200,
            -(10**200),
            1.5,
            True,
            False,
            None,
            "rog-ctl.sh",
            '{"helper":"rog-ctl.sh"}',
        ]
        malformed = [
            b"{",
            b"}",
            b'{"helper":',
            b'{"helper":"rog-ctl.sh",}',
            b"{helper:'rog-ctl.sh'}",
            b'{"helper":"rog-ctl.sh" "args":[]}',
            b'{"helper":"rog-ctl.sh","args":[1,,2]}',
            b'{"helper":"rog-ctl.sh","args":["unterminated',
            b'{"helper":"rog-ctl.sh"}\x00',
            b'{"helper":"rog-ctl.sh"} trailing',
            b"\xff\xfe\xfd",
            b"\x80\x81\x82",
            b'{"helper":"\xed\xa0\x80"}',
            b'{"helper":"rog-ctl.sh","n":' + (b"9" * 5000) + b"}",
        ]
        for i in range(CASES_PER_FAMILY):
            rec = _RecordingRunner()
            kind = i % 4
            if kind == 0:
                val = rng.choice(non_dicts)
                raw = json.dumps(val).encode("utf-8")
            elif kind == 1:
                base_raw = rng.choice(malformed)
                cut = rng.randint(1, len(base_raw))
                raw = base_raw[:cut] if rng.random() < 0.5 else base_raw + _rand_ascii(rng, 1, 8).encode("utf-8")
            elif kind == 2:
                # Random corrupt bytes including invalid UTF-8 and control chars
                length = rng.randint(1, 128)
                raw = bytes(rng.randint(0, 255) for _ in range(length))
                # Ensure accidental valid dict isn't generated as an allowed helper
                if raw.startswith(b"{"):
                    raw = b"{" + raw
            else:
                # Non-standard JSON tokens / extreme numbers in non-dict or bad-args positions
                raw = rng.choice(
                    [
                        b"NaN",
                        b"Infinity",
                        b"-Infinity",
                        b'{"helper": NaN}',
                        b'{"helper": Infinity}',
                        b'{"helper": "rog-ctl.sh", "args": [NaN]}',
                        b'{"helper": "rog-ctl.sh", "args": [Infinity]}',
                        b'{"helper": "rog-ctl.sh", "args": [true]}',
                        b'{"helper": "rog-ctl.sh", "args": [null]}',
                        b'{"helper": "rog-ctl.sh", "args": [1e999]}',
                    ]
                )
            with self.assertRaises(ValueError, msg=f"case={i} raw={raw[:48]!r}"):
                hd.parse_request(raw)
            reply = hd.handle(
                raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
            )
            _assert_structured_error(self, reply, f"case={i}")
            self.assertEqual(rec.calls, [], f"case={i}")


class TestHelperdNullBytesAndAllowlistFuzz(unittest.TestCase):
    """Fuzz null bytes, unknown helpers, path traversal, and shell metachars in helper."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.lib = _make_fake_libexec(base)
        self.pol = base / "policy"
        self.pol.write_text("x")

    def test_null_bytes_traversal_unknown_helpers_and_bad_arg_types(self):
        rng = random.Random(SEED + 3)
        disallowed_helpers = (
            "calibrate-fans.sh",
            "rog-monitor-safe-mode.sh",
            "rog-amdgpu.sh",
            "rog-py.sh",
            "install-system.sh",
            "sh",
            "bash",
            "pkexec",
            "python3",
            "",
            "rog-ctl.sh ",
            " rog-ctl.sh",
            "ROG-CTL.SH",
        )
        bad_arg_values = (
            None,
            True,
            False,
            0,
            1,
            -1,
            10**50,
            -(10**50),
            3.14,
            ["nested"],
            {"k": "v"},
        )
        for i in range(CASES_PER_FAMILY):
            rec = _RecordingRunner()
            mode = i % 5
            if mode == 0:
                # Raw NUL byte injected inside payload
                base = b'{"helper":"rog-ctl.sh","args":["battery-limit","80"]}'
                pos = rng.randint(0, len(base))
                raw = base[:pos] + b"\x00" + base[pos:]
            elif mode == 1:
                # Escaped \u0000 inside helper or inside one arg
                if rng.random() < 0.4:
                    helper = f"rog-ctl.sh\x00{_rand_ascii(rng, 0, 8)}"
                    args = ["smart-summary"]
                else:
                    helper = rng.choice(tuple(hd.HELPERS))
                    arg = f"{_rand_ascii(rng, 0, 8)}\x00{_rand_ascii(rng, 0, 8)}"
                    args = ["battery-limit", arg]
                raw = json.dumps({"helper": helper, "args": args}).encode("utf-8")
            elif mode == 2:
                # Path traversal or shell metacharacters in helper
                helper = rng.choice(TRAVERSALS) + rng.choice(SHELL_METACHARS) + _rand_ascii(rng, 0, 8)
                raw = json.dumps({"helper": helper, "args": ["x"]}).encode("utf-8")
            elif mode == 3:
                # Unknown helper or wrong helper type
                helper = rng.choice(disallowed_helpers) if rng.random() < 0.7 else rng.choice(bad_arg_values)
                raw = json.dumps({"helper": helper, "args": []}).encode("utf-8")
            else:
                # Allowed helper but non-list args or invalid element type in args
                helper = rng.choice(tuple(hd.HELPERS))
                if rng.random() < 0.35:
                    args = rng.choice((None, True, False, 123, "battery-limit", {"a": "b"}))
                else:
                    args = [rng.choice(bad_arg_values)]
                raw = json.dumps({"helper": helper, "args": args}).encode("utf-8")

            with self.assertRaises(ValueError, msg=f"mode={mode} case={i}"):
                hd.parse_request(raw)
            reply = hd.handle(
                raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
            )
            _assert_structured_error(self, reply, f"mode={mode} case={i}")
            self.assertEqual(rec.calls, [], f"mode={mode} case={i}")


class TestHelperdArgForwardingSafetyFuzz(unittest.TestCase):
    """Fuzz allowed helpers with traversal/metachars in args and untrusted JSON keys."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.lib = _make_fake_libexec(base)
        self.pol = base / "policy"
        self.pol.write_text("x")

    @LINUX
    def test_args_never_invoke_shell_and_denied_pkcheck_never_runs_helper(self):
        rng = random.Random(SEED + 4)
        helpers = tuple(hd.HELPERS)
        for i in range(CASES_PER_FAMILY):
            helper = rng.choice(helpers)
            nargs = rng.randint(1, 6)
            args = [
                f"{rng.choice(TRAVERSALS)}{rng.choice(SHELL_METACHARS)}{_rand_ascii(rng, 0, 12)}"
                for _ in range(nargs)
            ]
            payload = {
                "helper": helper,
                "args": args,
                "env": {"PATH": "/tmp/evil", "LD_PRELOAD": "/tmp/evil.so"},
                "shell": True,
                "cwd": "/",
                "uid": 0,
            }
            raw = json.dumps(payload).encode("utf-8")
            auth = rng.choice([0, 1, 2, 3, 127])
            rec = _RecordingRunner(auth=auth)
            reply = hd.handle(
                raw, os.getpid(), ME, libexec=str(self.lib), policy=str(self.pol), runner=rec, owner=ME
            )
            if auth != 0:
                self.assertFalse(reply["ok"])
                self.assertEqual(len(rec.calls), 1, f"case={i} only pkcheck may run")
                self.assertEqual(rec.calls[0][0][0], "/usr/bin/pkcheck")
            else:
                self.assertTrue(reply["ok"], f"case={i} reply={reply}")
                self.assertEqual(len(rec.calls), 2, f"case={i}")
                _pk_argv, _pk_kw = rec.calls[0]
                run_argv, run_kw = rec.calls[1]
                self.assertEqual(run_argv, [str(self.lib / helper), *args])
                self.assertFalse(run_kw.get("shell", False))
                self.assertIs(run_kw["stdin"], subprocess.DEVNULL)
                self.assertEqual(set(run_kw["env"]), {"PATH", "LANG", "PKEXEC_UID"})
                self.assertEqual(run_kw["env"]["PATH"], hd.HELPER_ENV["PATH"])


class TestRogCtlValidationFuzz(unittest.TestCase):
    """Fuzz rog-ctl validation paths (amdgpu_ctl, helper_client, tui_settings) with zero subprocesses."""

    def test_rog_ctl_validation_rejects_bad_inputs_without_subprocess(self):
        rng = random.Random(SEED + 5)
        bad_cards = (
            "../card0",
            "../../etc/passwd",
            "card0;id",
            "card0|id",
            "$(id)",
            "`id`",
            "card9999",
            "gpu0",
            "",
            None,
            0,
            True,
        )
        bad_actions = (
            "rm",
            "exec",
            "power-cap;id",
            "../power-cap",
            "$(id)",
            "`id`",
            "manual",
            "",
            None,
            123,
            False,
        )
        bad_nums_common = (
            None,
            True,
            False,
            "",
            "80",
            "80;id",
            "$(id)",
            "`id`",
            0,
            -1,
            10000,
            -10**9,
            10**9,
            80.5,
            float("nan"),
            float("inf"),
            float("-inf"),
            [],
            {},
        )
        bad_battery_limits = bad_nums_common + (19, 101)
        with mock.patch.object(subprocess, "run", side_effect=AssertionError("subprocess forbidden")):
            for i in range(CASES_PER_FAMILY):
                mode = i % 4
                if mode == 0:
                    card = rng.choice(bad_cards)
                    action = rng.choice(("power-cap", "power-cap-reset", "perf-level"))
                    val = 100 if action == "power-cap" else ("auto" if action == "perf-level" else None)
                    with self.assertRaises(ValueError, msg=f"mode0 case={i} card={card!r}"):
                        amdgpu_ctl.ctl_args(card, action, val)
                elif mode == 1:
                    card = f"card{rng.randint(0, 9)}"
                    action = rng.choice(bad_actions)
                    val = rng.choice(bad_nums_common)
                    with self.assertRaises(ValueError, msg=f"mode1 case={i} action={action!r}"):
                        amdgpu_ctl.ctl_args(card, action, val)
                elif mode == 2:
                    card = f"card{rng.randint(0, 9)}"
                    if rng.random() < 0.5:
                        val = rng.choice(bad_nums_common)
                        with self.assertRaises(ValueError, msg=f"mode2 cap case={i} val={val!r}"):
                            amdgpu_ctl.ctl_args(card, "power-cap", val)
                    else:
                        level = rng.choice(("manual", "auto;id", "$(id)", "`id`", "../low", "", None, True, 1))
                        with self.assertRaises(ValueError, msg=f"mode2 lvl case={i} level={level!r}"):
                            amdgpu_ctl.ctl_args(card, "perf-level", level)
                else:
                    # battery.limit & helper_client.eligible / split_pkexec guards
                    limit = rng.choice(bad_battery_limits)
                    item = tui_settings.Item("battery.limit", "battery", "set.battery_limit")
                    with self.assertRaises(ValueError, msg=f"mode3 limit case={i} limit={limit!r}"):
                        tui_settings.make_plan(item, limit, {"env": {}}, {})
                    bad_helper = rng.choice(TRAVERSALS) + rng.choice(SHELL_METACHARS)
                    self.assertFalse(helper_client.eligible(bad_helper, []))
                    self.assertFalse(helper_client.eligible("rog-ctl.sh", ["fans-restart"]))
                    self.assertIsNone(helper_client.split_pkexec(["/usr/bin/pkexec", f"/tmp/{bad_helper}"]))


class TestApplyPowerControlValidationFuzz(unittest.TestCase):
    """Fuzz apply-power-control validation path (validate_changes + PowerControl.apply)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patch_env = mock.patch.dict(os.environ, {"ROG_FW_ATTRS_DIR": self._tmp.name})
        patch_env.start()
        self.addCleanup(patch_env.stop)

    def test_apply_power_control_rejects_bad_inputs_without_subprocess(self):
        rng = random.Random(SEED + 6)
        valid_keys = ("pl1", "pl2", "dynamic_boost", "thermal_target")
        key_bounds = {c["key"]: (c["min"], c["max"]) for c in PROFILE_ENTRY["controls"] if c["key"] in valid_keys}
        bad_keys = (
            "../pl1",
            "pl1;id",
            "pl1|cat",
            "$(id)",
            "`id`",
            "fan_speed",
            "PATH",
            "shell",
            "pl1\x00",
            "",
            123,
            None,
        )
        bad_types = (
            None,
            True,
            False,
            "",
            "80",
            "80;id",
            "$(id)",
            "`id`",
            "../80",
            float("nan"),
            float("inf"),
            float("-inf"),
            [80],
            {"v": 80},
        )
        non_dicts = ([("pl1", 80)], "pl1=80", 80, True, None)
        pcl = power_control.PowerControl()

        def pick_invalid_val(k: str):
            lo, hi = key_bounds[k]
            if rng.random() < 0.5:
                return rng.choice(bad_types)
            return rng.choice((lo - 1, lo - 50, hi + 1, hi + 50, -10**12, 10**12))

        with mock.patch.object(power_control, "_active_profile_entry", return_value=PROFILE_ENTRY), mock.patch.object(
            power_control.subprocess, "run", side_effect=AssertionError("subprocess forbidden")
        ):
            for i in range(CASES_PER_FAMILY):
                mode = i % 4
                if mode == 0:
                    payload = rng.choice(non_dicts)
                    clean, err = power_control.validate_changes(payload, PROFILE_ENTRY)
                    self.assertIsNone(clean, f"mode0 case={i}")
                    self.assertIsInstance(err, str)
                    self.assertTrue(err)
                    res = pcl.apply(payload)
                elif mode == 1:
                    key = rng.choice(bad_keys)
                    payload = {key: rng.choice((80, "80;id", None))}
                    clean, err = power_control.validate_changes(payload, PROFILE_ENTRY)
                    self.assertIsNone(clean, f"mode1 case={i} key={key!r}")
                    self.assertTrue(err)
                    res = pcl.apply(payload)
                elif mode == 2:
                    key = rng.choice(valid_keys)
                    val = pick_invalid_val(key)
                    payload = {key: val}
                    clean, err = power_control.validate_changes(payload, PROFILE_ENTRY)
                    self.assertIsNone(clean, f"mode2 case={i} payload={payload!r}")
                    self.assertTrue(err)
                    res = pcl.apply(payload)
                else:
                    # Mixed batch: one valid control + one invalid value must block entire batch
                    bad_key = rng.choice(valid_keys[1:])
                    payload = {"pl1": 80, bad_key: pick_invalid_val(bad_key)}
                    clean, err = power_control.validate_changes(payload, PROFILE_ENTRY)
                    self.assertIsNone(clean, f"mode3 case={i} payload={payload!r}")
                    self.assertTrue(err)
                    res = pcl.apply(payload)

                self.assertIsInstance(res, dict, f"case={i}")
                self.assertFalse(res.get("ok"), f"case={i} res={res!r}")
                self.assertIsInstance(res.get("err"), str)
                self.assertTrue(res.get("err"))


class TestApplyGpuClocksValidationFuzz(unittest.TestCase):
    """Fuzz apply-gpu-clocks validation path (validate_offsets + PowerControl.apply)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patch_env = mock.patch.dict(os.environ, {"ROG_FW_ATTRS_DIR": self._tmp.name})
        patch_env.start()
        self.addCleanup(patch_env.stop)

    def test_apply_gpu_clocks_rejects_bad_inputs_without_subprocess(self):
        rng = random.Random(SEED + 7)
        bad_clock_vals = (
            None,
            True,
            False,
            "",
            "100",
            "100;id",
            "$(id)",
            "`id`",
            "../100",
            -201,
            201,
            -1001,
            1001,
            -2001,
            6001,
            -10**12,
            10**12,
            float("nan"),
            float("inf"),
            float("-inf"),
            [100],
            {"offset": 100},
        )
        bad_raw_offsets = (
            None,
            "",
            "100;id",
            "$(id)",
            "`id`",
            "../100",
            "0x10",
            float("nan"),
            float("inf"),
            float("-inf"),
            [],
            {},
        )
        pcl = power_control.PowerControl()

        with mock.patch.object(power_control, "_active_profile_entry", return_value=PROFILE_ENTRY), mock.patch.object(
            power_control.subprocess, "run", side_effect=AssertionError("subprocess forbidden")
        ):
            for i in range(CASES_PER_FAMILY):
                mode = i % 3
                if mode == 0:
                    # PowerControl.apply / validate_changes path for GPU clock keys
                    key = rng.choice(("base_clock_offset", "mem_clock_offset"))
                    val = rng.choice(bad_clock_vals)
                    if key == "mem_clock_offset" and isinstance(val, (int, float)) and -500 <= val <= 1000:
                        val = rng.choice((-501, 1001, -2001, 6001))
                    payload = {key: val}
                    clean, err = power_control.validate_changes(payload, PROFILE_ENTRY)
                    self.assertIsNone(clean, f"mode0 case={i} payload={payload!r}")
                    self.assertTrue(err)
                    res = pcl.apply(payload)
                    self.assertFalse(res.get("ok"), f"mode0 case={i}")
                    self.assertTrue(res.get("err"))
                elif mode == 1:
                    # gpu_clocks.validate_offsets out-of-range integer bounds
                    if rng.random() < 0.5:
                        core = rng.choice((-1001, 1001, rng.randint(-10**9, -1001), rng.randint(1001, 10**9)))
                        mem = rng.randint(-2000, 6000)
                    else:
                        core = rng.randint(-1000, 1000)
                        mem = rng.choice((-2001, 6001, rng.randint(-10**9, -2001), rng.randint(6001, 10**9)))
                    with self.assertRaises(ValueError, msg=f"mode1 case={i} core={core} mem={mem}"):
                        gpu_clocks.validate_offsets(core, mem)
                else:
                    # gpu_clocks.validate_offsets malformed types / metacharacters
                    if rng.random() < 0.5:
                        core, mem = rng.choice(bad_raw_offsets), 0
                    else:
                        core, mem = 0, rng.choice(bad_raw_offsets)
                    with self.assertRaises(
                        (ValueError, TypeError, OverflowError), msg=f"mode2 case={i} core={core!r} mem={mem!r}"
                    ):
                        gpu_clocks.validate_offsets(core, mem)


if __name__ == "__main__":
    unittest.main()
