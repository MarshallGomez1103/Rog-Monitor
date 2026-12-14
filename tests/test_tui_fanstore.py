"""fan-curves.json from the TUI: byte-identical to what the desktop app writes.

The reference is the REAL desktop/main.js: node loads it with a stub `electron` module,
child_process.execFile recorded (nothing runs, pkexec included) and the helper check
stubbed, then calls its own IPC handlers (get-fan-config -> set-fan-config-multi, the
path the fan editor's Save takes, and set-gaming-cap). The TUI writer must produce the
same bytes from the same file and the same change.
"""

import json
import os
import random
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path

from rog_monitor import tui_fanstore as fs

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")

HARNESS = r"""
const Module = require('module');
const path = require('path');
const repo = process.argv[2];
const op = JSON.parse(process.argv[3]);
const calls = [];
const cp = require('child_process');
cp.execFile = (cmd, args, opts, cb) => { calls.push([cmd, ...args]); cb(null, '', ''); };
cp.spawnSync = () => ({ status: 1, stdout: '' });  // no script defaults: saved curves only
const priv = require(path.join(repo, 'desktop', 'priv.js'));
priv.resolveHelper = (name) => ({ ok: true, path: path.join(priv.LIBEXEC, name) });
const handlers = {};
const fn = () => {};
function deep() {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : (k === Symbol.toPrimitive ? () => '' : deep())),
    apply: () => deep(), construct: () => deep(),
  });
}
const app = new Proxy({ isPackaged: false, whenReady: () => new Promise(() => {}),
  requestSingleInstanceLock: () => true, getPath: () => process.env.HOME, on: fn, setName: fn,
  quit: fn }, { get: (t, k) => (k in t ? t[k] : deep()) });
const electron = new Proxy({ app, ipcMain: { handle: (c, f) => { handlers[c] = f; }, on: fn } },
  { get: (t, k) => (k in t ? t[k] : deep()) });
const load = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electron;
  return load.apply(this, arguments);
};
require(path.join(repo, 'desktop', 'main.js'));
(async () => {
  let res;
  if (op.kind === 'cap') {
    const cfg = await handlers['get-fan-config'](null, op.profile);
    const model = require(path.join(repo, 'desktop', 'renderer', 'fan-curve-model.js'));
    const caps = { ...cfg.cap };
    if (op.cap === null) delete caps[op.fan]; else caps[op.fan] = op.cap;
    const capByFan = model.capMapFromSource(caps, Object.keys(cfg.curves));
    res = await handlers['set-fan-config-multi'](null,
      { profiles: [{ profile: op.profile, curves: cfg.curves, capByFan }] });
  } else if (op.kind === 'gaming') {
    res = await handlers['set-gaming-cap'](null, op.cap);
  } else {
    res = JSON.stringify(op.bits.map((h) => Buffer.from(h, 'hex').readDoubleBE(0)));
  }
  process.stdout.write(JSON.stringify({ res, calls }));
  process.exit(0);
})().catch((e) => { process.stderr.write(String(e.stack || e)); process.exit(2); });
"""

CURVE = {"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [0, 20, 40, 60, 90, 120, 180, 255]}


def curves(**over):
    out = {k: json.loads(json.dumps(CURVE)) for k in fs.fan_keys()}
    out.update(over)
    return out


def realistic_store():
    return {
        "version": 2,
        "cap_rpm": {"cpu": 6000, "gpu": 6000},
        "profiles": {
            "quiet": {**curves(), "cap_rpm": {"cpu": 4500, "gpu": 4500}},
            "balanced": curves(),
            "performance": {**curves(), "cap_rpm": {"cpu": 6500.5, "gpu": 6500, "mid": 1500}},
        },
        "max_rpm": {"cpu": 6900, "gpu": 6800, "mid": 7400},
        "calibration": {"cpu": [[0, 0], [60, 1800], [120, 3900], [255, 6900]]},
        "gaming_cap_rpm": 6100,
    }


WEIRD_TEXT = """{
"zeta": 1.0, "10": [1e21, 1e-7, 0.1, -0.0, 5e-324, 123456789012345678901234, 1.5e300],
"2": "ñandú 日本 😀 \\u0001 \\u2028 \\ud800 tab\\t quote\\" back\\\\ /",
"01": {}, "nested": {"b": [], "a": {"x": 1, "x": 2}},
"profiles": {"balanced": {"note": "kept?", "mid": %(c)s, "cap_rpm": {"mid": 3000},
                          "gpu": %(c)s, "cpu": %(c)s},
             "performance": %(full)s},
"max_rpm": {"cpu": 7000.0},
"cap_rpm": 5000
}"""


def js_reference(store_text: str, op: dict) -> tuple[bytes, list, dict]:
    """(bytes main.js wrote, commands it ran, handler result) for `op` on `store_text`."""
    with tempfile.TemporaryDirectory() as home:
        conf = Path(home, ".config", "rog-monitor")
        conf.mkdir(parents=True)
        target = conf / "fan-curves.json"
        target.write_text(store_text, encoding="utf-8")
        script = Path(home, "harness.js")
        script.write_text(HARNESS)
        env = {**os.environ, "HOME": home}
        env.pop("XDG_CONFIG_HOME", None)
        proc = subprocess.run([NODE, str(script), str(ROOT), json.dumps(op)], capture_output=True,
                              text=True, env=env, timeout=60, cwd=home)
        if proc.returncode != 0:
            raise AssertionError(proc.stderr[-2000:])
        out = json.loads(proc.stdout)
        return target.read_bytes(), out["calls"], out["res"]


def tui_bytes(store_text: str, op: dict) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp, "fan-curves.json")
        path.write_text(store_text, encoding="utf-8")
        store = fs.load_store(path, missing_ok=op["kind"] == "gaming")
        if op["kind"] == "cap":
            new = fs.with_profile_cap(store, op["profile"], fs.fan_keys(), op["fan"], op["cap"])
        else:
            new = fs.with_gaming_cap(store, op["cap"])
        fs.write_store(new, path)
        return path.read_bytes()


@unittest.skipUnless(NODE, "node is needed to run desktop/main.js")
class ByteIdenticalToTheApp(unittest.TestCase):
    def assert_same(self, store_text, op, restart=True):
        js, calls, res = js_reference(store_text, op)
        self.assertTrue(res is not None)
        self.assertEqual(tui_bytes(store_text, op), js)
        if restart:  # the app's Save runs pkexec rog-ctl.sh fans-restart exactly once
            self.assertEqual(calls, [["/usr/bin/pkexec",
                                      "/usr/local/libexec/rog-monitor/rog-ctl.sh",
                                      "fans-restart"]])
        return js

    def test_per_fan_cap_on_a_realistic_store(self):
        text = json.dumps(realistic_store(), indent=2) + "\n"
        for profile, fan, cap in (("performance", "cpu", 5200), ("performance", "mid", None),
                                  ("quiet", "gpu", 3000), ("balanced", "cpu", 7000),
                                  ("quiet", "cpu", None)):
            with self.subTest(profile=profile, fan=fan, cap=cap):
                out = json.loads(self.assert_same(text, {"kind": "cap", "profile": profile,
                                                         "fan": fan, "cap": cap}))
                self.assertNotIn("cap_rpm", out)  # the global cap is dropped, as in the app
                for key in ("version", "max_rpm", "calibration", "gaming_cap_rpm"):
                    self.assertEqual(out[key], realistic_store()[key])

    def test_odd_but_valid_json_is_kept_byte_for_byte(self):
        c = json.dumps(CURVE)
        full = json.dumps({**curves(), "cap_rpm": {"gpu": 4000}})
        text = WEIRD_TEXT % {"c": c, "full": full}
        self.assert_same(text, {"kind": "cap", "profile": "balanced", "fan": "gpu", "cap": 4400})
        self.assert_same(text, {"kind": "cap", "profile": "performance", "fan": "gpu", "cap": None})

    def test_compact_and_minified_files(self):
        store = realistic_store()
        for text in (json.dumps(store), json.dumps(store, indent=4), json.dumps(store) + "\n\n"):
            with self.subTest(size=len(text)):
                self.assert_same(text, {"kind": "cap", "profile": "performance", "fan": "gpu",
                                        "cap": 6000})

    def test_gaming_cap(self):
        text = json.dumps(realistic_store(), indent=2) + "\n"
        for cap in (5500, None, 2000):
            with self.subTest(cap=cap):
                self.assert_same(text, {"kind": "gaming", "cap": cap}, restart=False)
        weird = WEIRD_TEXT % {"c": json.dumps(CURVE), "full": json.dumps(curves())}
        self.assert_same(weird, {"kind": "gaming", "cap": 4800}, restart=False)

    def test_number_spelling_matches_javascript(self):
        rnd = random.Random(7)
        values = [0.1, 1e21, 1e-7, 1e-6, 123e-20, 2 ** 53 + 2, 2.0 ** 60, 1 / 3, 1e300, 5e-324,
                  -1.5, 100.0, 1234567.125, 0.000001234, 9.999999999999999e20]
        values += [struct.unpack(">d", rnd.getrandbits(64).to_bytes(8, "big"))[0] for _ in range(1500)]
        values += [rnd.uniform(-1e6, 1e6) for _ in range(500)]
        values = [v for v in values if v == v]  # NaN bit patterns: not JSON
        bits = [struct.pack(">d", v).hex() for v in values]
        _, _, res = js_reference("{}", {"kind": "numbers", "bits": bits})
        mine = "[" + ",".join(fs.js_number(v) for v in values) + "]"
        self.assertEqual(mine, res)


class Refusals(unittest.TestCase):
    """What the app would turn into default curves or reject, the TUI refuses."""

    def test_profile_without_saved_curves(self):
        store = realistic_store()
        store["profiles"]["balanced"] = {"cpu": CURVE}
        with self.assertRaises(fs.StoreError) as err:
            fs.with_profile_cap(store, "balanced", ["cpu", "gpu", "mid"], "cpu", 4000)
        self.assertEqual(err.exception.code, "no_curves")

    def test_invalid_curve_like_priv_js(self):
        bad = {"temps": CURVE["temps"], "pwms": [0, 0, 0, 0, 0, 0, 100, 100]}
        store = {"profiles": {"quiet": {"cpu": bad, "gpu": CURVE, "mid": CURVE}}}
        with self.assertRaises(fs.StoreError) as err:
            fs.with_profile_cap(store, "quiet", ["cpu", "gpu", "mid"], "gpu", 4000)
        self.assertEqual(err.exception.code, "bad_curve")
        self.assertIsNone(fs.validate_curve(CURVE))
        self.assertIsNotNone(fs.validate_curve({"temps": [1] * 8, "pwms": [255] * 8}))
        self.assertIsNotNone(fs.validate_curve({"temps": CURVE["temps"][:7], "pwms": [255] * 7}))

    def test_cap_below_the_app_minimum(self):
        store = {"profiles": {"quiet": curves()}}
        with self.assertRaises(fs.StoreError) as err:
            fs.with_profile_cap(store, "quiet", fs.fan_keys(), "cpu", 1900)
        self.assertEqual(err.exception.code, "cap_low")

    def test_unexpected_cap_values_and_bad_files(self):
        store = {"profiles": {"quiet": {**curves(), "cap_rpm": {"cpu": "4500"}}}}
        with self.assertRaises(fs.StoreError):
            fs.with_profile_cap(store, "quiet", fs.fan_keys(), "gpu", 4000)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fan-curves.json")
            for text, code in (("{broken", "unreadable"), ("[1, 2]", "not_object"),
                               ('{"a": NaN}', "unreadable"), ("\ufeff{}", "unreadable")):
                path.write_text(text, encoding="utf-8")
                with self.subTest(text=text), self.assertRaises(fs.StoreError) as err:
                    fs.load_store(path)
                self.assertEqual(err.exception.code, code)
            path.unlink()
            self.assertEqual(fs.load_store(path, missing_ok=True), {})
            with self.assertRaises(fs.StoreError):
                fs.load_store(path)

    def test_failed_load_never_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fan-curves.json")
            path.write_text("{broken")
            with self.assertRaises(fs.StoreError):
                fs.load_store(path)
            self.assertEqual(path.read_text(), "{broken")


class Helpers(unittest.TestCase):
    def test_js_number_examples(self):
        cases = {1.0: "1", 0.1: "0.1", 1e21: "1e+21", 1e20: "100000000000000000000",
                 1e-7: "1e-7", 1e-6: "0.000001", -0.0: "0", 2.0 ** 60: "1152921504606847000",
                 float("inf"): "null", 123456789012345678901234: "1.2345678901234569e+23",
                 1.5: "1.5", -2.5e-8: "-2.5e-8"}
        for value, text in cases.items():
            self.assertEqual(fs.js_number(value), text, value)

    def test_key_order_and_strings(self):
        text = fs.js_stringify({"b": 1, "10": 2, "2": 3, "01": 4, "4294967295": 5, "a\u2028": "\x01"})
        self.assertEqual(text, '{\n  "2": 3,\n  "10": 2,\n  "b": 1,\n  "01": 4,\n'
                               '  "4294967295": 5,\n  "a\u2028": "\\u0001"\n}')
        self.assertEqual(fs.js_stringify({"a": [], "b": {}}), '{\n  "a": [],\n  "b": {}\n}')

    def test_fan_keys_from_a_fake_hwmon(self):
        with tempfile.TemporaryDirectory() as tmp:
            chip = Path(tmp, "hwmon7")
            chip.mkdir()
            (chip / "name").write_text("asus_custom_fan_curve\n")
            for i in (1, 2, 4):
                (chip / f"pwm{i}_auto_point1_pwm").write_text("0\n")
            self.assertEqual(fs.fan_keys(Path(tmp)), ["cpu", "gpu", "fan4"])
            self.assertEqual(fs.curve_chip(Path(tmp)), chip)
            self.assertEqual(fs.fan_keys(Path(tmp, "none")), ["cpu", "gpu", "mid"])

    def test_risk_matches_the_app_rule(self):
        view = {"curves": {"cpu": CURVE}, "max_rpm": {"cpu": 7000}, "calibration": {}}
        self.assertTrue(fs.cap_is_risky(view, "cpu", 2000))    # PWM limit ~72 < 150
        self.assertFalse(fs.cap_is_risky(view, "cpu", 6500))   # limit ~233
        self.assertFalse(fs.cap_is_risky(view, "cpu", None))
        calibrated = {"curves": {"cpu": CURVE},
                      "calibration": {"cpu": [[0, 0], [100, 3000], [200, 6000], [255, 7000]]}}
        self.assertEqual(fs.cap_to_pwm(calibrated, 7200, "cpu"), 255)
        self.assertEqual(fs.cap_to_pwm(calibrated, 3000, "cpu"), 99)  # Math.round(98.5)


if __name__ == "__main__":
    unittest.main()
