"""Multi-OS contract fixture tests for schema-1 snapshots and schema-2 NDJSON streams."""

import copy
import json
import unittest
from pathlib import Path

from rog_monitor.telemetry_protocol import TelemetryEncoder

try:
    from test_contract import EVENT_CTX, EXPECTED_SCHEMA, REQUIRED, check
except ImportError:
    from tests.test_contract import EVENT_CTX, EXPECTED_SCHEMA, REQUIRED, check

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
NDJSON_DIR = FIXTURES_DIR / "ndjson"
OS_LIST = ("linux", "windows", "macos")


def validate_v2_envelope(message):
    """Validate one schema-2 transport envelope and return it, or raise ValueError."""
    if not isinstance(message, dict):
        raise ValueError("envelope must be a dict")
    if type(message.get("schema")) is not int or message["schema"] != 2:
        raise ValueError("expected schema 2 envelope")
    msg_type = message.get("type")
    if msg_type not in ("snapshot", "delta"):
        raise ValueError(f"invalid message type: {msg_type!r}")
    stream = message.get("stream")
    if not isinstance(stream, str) or not stream:
        raise ValueError("invalid stream id")
    seq = message.get("seq")
    if type(seq) is not int or seq < 0:
        raise ValueError("invalid sequence number")
    data = message.get("data")
    if not isinstance(data, dict):
        raise ValueError("envelope data must be a dict")
    if msg_type == "snapshot":
        if not isinstance(data.get("series"), dict):
            raise ValueError("snapshot message missing series dict")
    else:
        patches = message.get("series")
        if not isinstance(patches, dict):
            raise ValueError("delta message missing series patch dict")
        for name, patch in patches.items():
            if not isinstance(name, str) or not isinstance(patch, dict):
                raise ValueError("invalid series patch entry")
            if patch.get("remove") is True:
                continue
            if "replace" in patch:
                if not isinstance(patch["replace"], list):
                    raise ValueError("replace patch must be a list")
                continue
            if (
                type(patch.get("drop")) is not int
                or patch["drop"] < 0
                or not isinstance(patch.get("append"), list)
            ):
                raise ValueError("delta patch must be remove, replace, or drop+append")
    return message


def apply_v2_message(previous, message):
    """Validate and apply one schema-2 message to produce a schema-1 snapshot."""
    validate_v2_envelope(message)
    if message["type"] == "snapshot":
        return copy.deepcopy(message["data"])
    if previous is None or not isinstance(previous.get("series"), dict):
        raise ValueError("delta received without baseline snapshot")
    rebuilt = copy.deepcopy(message["data"])
    series = copy.deepcopy(previous["series"])
    for name, patch in message["series"].items():
        if patch.get("remove") is True:
            series.pop(name, None)
        elif "replace" in patch:
            series[name] = list(patch["replace"])
        else:
            drop = patch["drop"]
            prev_vals = series.get(name)
            if prev_vals is None or drop > len(prev_vals):
                raise ValueError(f"cannot drop {drop} points from series {name!r}")
            series[name] = prev_vals[drop:] + list(patch["append"])
    rebuilt["series"] = series
    return rebuilt


def decode_ndjson_stream(text):
    """Parse non-empty NDJSON lines, validate envelopes, and reconstruct snapshots."""
    lines = [line for line in text.splitlines() if line.strip()]
    if not lines:
        raise ValueError("empty NDJSON stream")
    messages = [validate_v2_envelope(json.loads(line)) for line in lines]
    snapshots = []
    current = None
    for idx, msg in enumerate(messages):
        if msg["seq"] != idx:
            raise ValueError(f"unexpected seq {msg['seq']} at index {idx}")
        current = apply_v2_message(current, msg)
        snapshots.append(current)
    return messages, snapshots


class ContractFixturesTest(unittest.TestCase):
    def _load_v1(self, os_name):
        path = NDJSON_DIR / f"{os_name}-v1.json"
        self.assertTrue(path.is_file(), f"missing fixture: {path}")
        return json.loads(path.read_text(encoding="utf-8"))

    def _load_v2_stream(self, os_name):
        path = NDJSON_DIR / f"{os_name}-v2-stream.ndjson"
        self.assertTrue(path.is_file(), f"missing fixture: {path}")
        return path.read_text(encoding="utf-8")

    def test_v1_os_fixtures_match_contract_spec(self):
        for os_name in OS_LIST:
            with self.subTest(os=os_name):
                doc = self._load_v1(os_name)
                self.assertEqual(doc["schema"], EXPECTED_SCHEMA)
                self.assertEqual(check(doc, REQUIRED), [])
                for ev in doc["events"]:
                    self.assertGreaterEqual(len(ev), 4)
                    if len(ev) > 4:
                        self.assertEqual(check(ev[4], EVENT_CTX), [])

    def test_v1_os_graceful_unavailable_semantics(self):
        linux = self._load_v1("linux")
        self.assertTrue(linux["fans"])
        self.assertIsInstance(linux["power_control"], dict)
        self.assertIsInstance(linux["platform_profile"], dict)
        self.assertTrue(linux["rapl_available"])
        self.assertIsNotNone(linux["cpu_watts"])
        self.assertTrue(linux["sys"]["disk_io"])
        self.assertIsInstance(linux["gpu"]["active"], dict)

        for os_name in ("windows", "macos"):
            with self.subTest(os=os_name):
                doc = self._load_v1(os_name)
                self.assertEqual(doc["fans"], [])
                self.assertIsNone(doc["power_control"])
                self.assertIsNone(doc["aura"])
                self.assertIsNone(doc["platform_profile"])
                self.assertIsNone(doc["ppd_profile"])
                self.assertIsNone(doc["asus_profile"])
                self.assertIsNone(doc["cpu"]["iowait"])
                self.assertIsNone(doc["cpu"]["steal"])
                self.assertEqual(doc["sys"]["disk_io"], [])

        windows = self._load_v1("windows")
        self.assertIsNone(windows["cpu"]["avg"])
        self.assertIsNone(windows["sys"]["load"])

        macos = self._load_v1("macos")
        self.assertIsNone(macos["cpu"]["avg"])
        self.assertIsNone(macos["cpu"]["freq_ghz"])
        self.assertIsNone(macos["gpu"]["active"]["temp"])
        self.assertIsNone(macos["gpu"]["active"]["power"])
        self.assertIsNone(macos["battery"]["charge_limit"])

    def test_v2_ndjson_streams_roundtrip_and_resync(self):
        for os_name in OS_LIST:
            with self.subTest(os=os_name):
                messages, snapshots = decode_ndjson_stream(self._load_v2_stream(os_name))
                self.assertEqual([m["type"] for m in messages], ["snapshot", "delta", "snapshot"])
                self.assertEqual([m["seq"] for m in messages], [0, 1, 2])
                for idx, snap in enumerate(snapshots):
                    self.assertEqual(snap["schema"], EXPECTED_SCHEMA, idx)
                    self.assertEqual(check(snap, REQUIRED), [], idx)

                encoder = TelemetryEncoder(messages[0]["stream"], snapshot_interval=2)
                reencoded = [encoder.encode(snap) for snap in snapshots]
                self.assertEqual(reencoded, messages)

    def test_backward_compatibility_with_existing_v1_and_v2_fixtures(self):
        v1_doc = json.loads((FIXTURES_DIR / "snapshot-v1.json").read_text(encoding="utf-8"))
        self.assertEqual(v1_doc["schema"], EXPECTED_SCHEMA)
        self.assertEqual(check(v1_doc, REQUIRED), [])
        encoded = TelemetryEncoder("compat-v1").encode(v1_doc)
        self.assertEqual(encoded["type"], "snapshot")
        self.assertEqual(check(encoded["data"], REQUIRED), [])

        v2_messages = json.loads((FIXTURES_DIR / "telemetry-v2.json").read_text(encoding="utf-8"))
        self.assertEqual([m["type"] for m in v2_messages], ["snapshot", "delta", "delta"])
        rebuilt = None
        for tick, msg in enumerate(v2_messages):
            rebuilt = apply_v2_message(rebuilt, msg)
            self.assertEqual(rebuilt["schema"], EXPECTED_SCHEMA)
            self.assertEqual(rebuilt["ts"], 1_700_000_000 + tick)

    def test_negative_rejects_missing_keys_wrong_types_and_bad_envelopes(self):
        baseline = self._load_v1("linux")

        missing_cpu = copy.deepcopy(baseline)
        del missing_cpu["cpu"]["usage"]
        self.assertTrue(check(missing_cpu, REQUIRED))

        wrong_type = copy.deepcopy(baseline)
        wrong_type["cpu"]["usage"] = "42%"
        self.assertTrue(check(wrong_type, REQUIRED))

        bool_as_num = copy.deepcopy(baseline)
        bool_as_num["schema"] = True
        self.assertTrue(check(bool_as_num, REQUIRED))

        wrong_fans = copy.deepcopy(baseline)
        wrong_fans["fans"] = {}
        self.assertTrue(check(wrong_fans, REQUIRED))

        bad_envelopes = [
            "not-a-dict",
            {"schema": 1, "type": "snapshot", "stream": "s", "seq": 0, "data": baseline},
            {"schema": 2, "type": "patch", "stream": "s", "seq": 0, "data": baseline},
            {"schema": 2, "type": "snapshot", "stream": "", "seq": 0, "data": baseline},
            {"schema": 2, "type": "snapshot", "stream": "s", "seq": -1, "data": baseline},
            {"schema": 2, "type": "snapshot", "stream": "s", "seq": True, "data": baseline},
            {"schema": 2, "type": "snapshot", "stream": "s", "seq": 0, "data": {}},
            {"schema": 2, "type": "delta", "stream": "s", "seq": 1, "data": {}},
            {
                "schema": 2,
                "type": "delta",
                "stream": "s",
                "seq": 1,
                "data": {},
                "series": {"cpu_temp": {"drop": -1, "append": [1]}},
            },
        ]
        for bad in bad_envelopes:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_v2_envelope(bad)

        with self.assertRaises(ValueError):
            apply_v2_message(
                None,
                {"schema": 2, "type": "delta", "stream": "s", "seq": 1, "data": {}, "series": {}},
            )

        with self.assertRaises(ValueError):
            TelemetryEncoder("neg").encode({"schema": 2, "series": {}})


if __name__ == "__main__":
    unittest.main()
