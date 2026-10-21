"""Pure schema-2 encoding: bounded histories and schema-1 equivalence."""

import copy
import json
import unittest
from pathlib import Path

from rog_monitor.telemetry_protocol import MAX_POINTS, MAX_SERIES, TelemetryEncoder


FIXTURE = Path(__file__).parent / "fixtures" / "snapshot-v1.json"


def snapshot(tick=0, values=None):
    return {"schema": 1, "version": "22.0.0", "ts": 1_700_000_000 + tick,
            "cpu": {"usage": tick % 100}, "gpu": {"active": None},
            "series": {"cpu_temp": [0, None] if values is None else values}}


def reconcile(previous, message):
    """Independent reference consumer for byte-for-byte semantic equivalence."""
    if message["type"] == "snapshot":
        return copy.deepcopy(message["data"])
    result = copy.deepcopy(message["data"])
    result["series"] = copy.deepcopy(previous["series"])
    for name, patch in message["series"].items():
        if patch.get("remove"):
            del result["series"][name]
        elif "replace" in patch:
            result["series"][name] = list(patch["replace"])
        else:
            result["series"][name] = result["series"][name][patch["drop"]:] + patch["append"]
    return result


class TelemetryProtocol(unittest.TestCase):
    def test_initial_snapshot_preserves_schema_one_fixture_without_timestamp(self):
        original = json.loads(FIXTURE.read_text())
        self.assertNotIn("ts", original)
        message = TelemetryEncoder("test").encode(original)
        self.assertEqual(message, {"schema": 2, "type": "snapshot", "stream": "test",
                                   "seq": 0, "data": original})
        self.assertNotIn("ts", message["data"])

    def test_delta_sends_current_fields_and_one_appended_point(self):
        encoder = TelemetryEncoder("test")
        encoder.encode(snapshot(values=[0, None]))
        current = snapshot(1, [0, None, 5])
        message = encoder.encode(current)
        self.assertEqual(message, {"schema": 2, "type": "delta", "stream": "test", "seq": 1,
                                   "data": {k: v for k, v in current.items() if k != "series"},
                                   "series": {"cpu_temp": {"drop": 0, "append": [5]}}})

    def test_rollover_retains_zero_and_none(self):
        encoder = TelemetryEncoder("test")
        previous = snapshot(values=[1, 0, None])
        encoder.encode(previous)
        current = snapshot(1, [0, None, 0])
        message = encoder.encode(current)
        self.assertEqual(message["series"], {"cpu_temp": {"drop": 1, "append": [0]}})
        self.assertEqual(reconcile(previous, message), current)

    def test_add_replace_remove_and_empty_series(self):
        encoder = TelemetryEncoder("test")
        previous = snapshot(values=[1, 2])
        previous["series"]["gpu_temp"] = [None, None]
        encoder.encode(previous)
        current = snapshot(1, [8, 9])
        current["series"]["cpu_power"] = []
        message = encoder.encode(current)
        self.assertEqual(message["series"], {"cpu_temp": {"replace": [8, 9]},
                                            "gpu_temp": {"remove": True},
                                            "cpu_power": {"replace": []}})
        self.assertEqual(reconcile(previous, message), current)

    def test_unchanged_series_does_not_resend_history(self):
        encoder = TelemetryEncoder("test")
        encoder.encode(snapshot())
        self.assertEqual(encoder.encode(snapshot(1))["series"], {})

    def test_all_old_points_can_expire_between_ticks(self):
        encoder = TelemetryEncoder("test")
        previous = snapshot(values=[1, 2, 3])
        encoder.encode(previous)
        current = snapshot(10, [4])
        message = encoder.encode(current)
        self.assertEqual(message["series"], {"cpu_temp": {"drop": 3, "append": [4]}})
        self.assertEqual(reconcile(previous, message), current)

    def test_periodic_snapshot_at_most_every_30_ticks(self):
        encoder = TelemetryEncoder("test")
        for tick in range(101):
            message = encoder.encode(snapshot(tick, [tick]))
            self.assertEqual(message["seq"], tick)
            self.assertEqual(message["type"], "snapshot" if tick % 30 == 0 else "delta")

    def test_150_ticks_equivalent_with_rollovers_gaps_and_series_changes(self):
        encoder = TelemetryEncoder("test")
        rebuilt = None
        histories = {"cpu_temp": [], "gpu_temp": []}
        for tick in range(150):
            for i, values in enumerate(histories.values()):
                values.append(None if tick % 7 == i else tick % 11)
                del values[:-13]
            if tick == 40:
                histories["cpu_power"] = [0]
            if tick == 75:
                del histories["gpu_temp"]
            current = snapshot(tick)
            current["series"] = copy.deepcopy(histories)
            message = encoder.encode(current)
            rebuilt = reconcile(rebuilt, message)
            self.assertEqual(rebuilt, current, tick)

    def test_input_and_returned_messages_do_not_alias_encoder_state(self):
        encoder = TelemetryEncoder("test")
        first = snapshot(values=[1, 2])
        untouched = copy.deepcopy(first)
        emitted = encoder.encode(first)
        self.assertEqual(first, untouched)
        first["series"]["cpu_temp"].clear()
        emitted["data"]["series"]["cpu_temp"].append(9)
        emitted["data"]["cpu"]["usage"] = 999
        message = encoder.encode(snapshot(1, [1, 2, 3]))
        self.assertEqual(message["series"], {"cpu_temp": {"drop": 0, "append": [3]}})
        message["series"]["cpu_temp"]["append"].append(99)
        next_message = encoder.encode(snapshot(2, [1, 2, 3, 4]))
        self.assertEqual(next_message["series"]["cpu_temp"], {"drop": 0, "append": [4]})

    def test_restarted_encoder_starts_new_stream_with_snapshot(self):
        old = TelemetryEncoder("old")
        old.encode(snapshot())
        old.encode(snapshot(1))
        message = TelemetryEncoder("new").encode(snapshot(2))
        self.assertEqual((message["stream"], message["seq"], message["type"]),
                         ("new", 0, "snapshot"))

    def test_config_limits(self):
        for stream in ("", None, 1, "a" * 129):
            with self.subTest(stream=stream), self.assertRaises(ValueError):
                TelemetryEncoder(stream)
        for interval in (0, -1, 31, True, 1.5):
            with self.subTest(interval=interval), self.assertRaises(ValueError):
                TelemetryEncoder("test", snapshot_interval=interval)
        encoder = TelemetryEncoder("test", snapshot_interval=1)
        self.assertEqual(encoder.encode(snapshot())["type"], "snapshot")
        self.assertEqual(encoder.encode(snapshot(1))["type"], "snapshot")

    def test_rejects_invalid_payload_without_consuming_sequence(self):
        invalid = [None, [], {}, {"schema": True, "series": {}},
                   {"schema": 2, "series": {}}, {"schema": 1, "series": []}]
        for values in ([True], ["1"], [float("nan")], [float("inf")], [{}], (1, 2)):
            invalid.append(snapshot(values=values))
        for name in ("__proto__", "constructor", "A", "../a", "a" * 65, 1):
            bad = snapshot()
            bad["series"] = {name: []}
            invalid.append(bad)
        invalid.append({**snapshot(), "cpu": {"usage": float("nan")}})
        invalid.append({**snapshot(), "series": {f"a{i}": [] for i in range(MAX_SERIES + 1)}})
        invalid.append(snapshot(values=[0] * (MAX_POINTS + 1)))
        encoder = TelemetryEncoder("test")
        encoder.encode(snapshot())
        for bad in invalid:
            with self.subTest(bad_type=type(bad).__name__), self.assertRaises(ValueError):
                encoder.encode(bad)
        self.assertEqual(encoder.encode(snapshot(1))["seq"], 1)

    def test_optional_timestamp_must_be_finite_numeric(self):
        for ts in (True, "now", None, -1, float("nan"), float("inf")):
            with self.subTest(ts=ts), self.assertRaises(ValueError):
                TelemetryEncoder("test").encode({**snapshot(), "ts": ts})
        self.assertEqual(TelemetryEncoder("test").encode({**snapshot(), "ts": 0})["data"]["ts"], 0)

    def test_oversized_numeric_values_raise_value_error(self):
        for current in (snapshot(values=[10 ** 400]), {**snapshot(), "ts": 10 ** 400}):
            with self.assertRaises(ValueError):
                TelemetryEncoder("test").encode(current)

    def test_shared_schema_two_fixture_reconciles_to_expected_histories(self):
        messages = json.loads((FIXTURE.parent / "telemetry-v2.json").read_text())
        rebuilt = None
        for tick, message in enumerate(messages):
            rebuilt = reconcile(rebuilt, message)
            self.assertEqual(rebuilt["ts"], 1_700_000_000 + tick)
            self.assertEqual(rebuilt["schema"], 1)
            self.assertEqual(rebuilt["series"]["cpu_temp"],
                             ([0, None], [0, None, 55], [None, 55, 0])[tick])

    def test_accepts_defined_maximum_points_and_series(self):
        encoder = TelemetryEncoder("test")
        current = snapshot(values=[None] * MAX_POINTS)
        current["series"].update({f"a{i}": [] for i in range(MAX_SERIES - 1)})
        self.assertEqual(encoder.encode(current)["data"], current)

    def test_measured_transport_is_smaller_with_eight_rolling_series(self):
        encoder = TelemetryEncoder("measure")
        histories = {f"metric{i}": [float(j % (17 + i)) for j in range(600)] for i in range(8)}
        before = after = 0
        for tick in range(1000):
            for i, values in enumerate(histories.values()):
                values.append(None if tick % 97 == 0 else float((tick + i) % 100))
                del values[:-600]
            current = snapshot(tick)
            current["series"] = histories
            before += len(json.dumps(current).encode()) + 1
            after += len(json.dumps(encoder.encode(current), separators=(",", ":")).encode()) + 1
        self.assertLess(after, before * 0.15)


if __name__ == "__main__":
    unittest.main()
