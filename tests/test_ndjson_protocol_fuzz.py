"""Deterministic seeded NDJSON and schema-2 telemetry protocol fuzz tests.

Exercises Python TelemetryEncoder (src/rog_monitor/telemetry_protocol.py) and
pipes deterministic raw byte / NDJSON streams into Node's parseNdjson
(desktop/backend-bridge.js) and createTelemetryDecoder
(desktop/telemetry-protocol.js) in a single bounded subprocess.
"""

from __future__ import annotations

import copy
import json
import random
import shutil
import subprocess
import unittest
from pathlib import Path

from rog_monitor.telemetry_protocol import TelemetryEncoder

REPO = Path(__file__).resolve().parent.parent
SEED = 20261217
HAS_NODE = shutil.which("node") is not None

INVALID_IDS = ("Bad", "constructor", "prototype", "__proto__", "", "a" * 65, "../x", "1abc")
VALID_IDS = ("cpu_temp", "gpu_temp", "fan_rpm", "mem_used", "pwr_w", "s0")

NODE_DRIVER = r"""
'use strict';
const { StringDecoder } = require('string_decoder');
const { createTelemetryDecoder } = require('./desktop/telemetry-protocol.js');
const { parseNdjson, createParserState } = require('./desktop/backend-bridge.js');

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const out = { byteParser: [], protocol: [] };

  // 1. Byte-stream fuzzing of parseNdjson with StringDecoder + small maxBuffer.
  let state = createParserState();
  const utf8 = new StringDecoder('utf8');
  for (const item of input.byteChunks) {
    const text = utf8.write(Buffer.from(item.hex, 'hex'));
    const res = parseNdjson(state, text, item.maxBuffer);
    state = res.state;
    out.byteParser.push({
      tag: item.tag,
      bufferLen: state.buffer.length,
      discarding: state.discarding,
      overflow: res.overflow,
      badCount: res.bad.length,
      msgCount: res.messages.length,
      frames: res.frames,
    });
  }

  // 2. Protocol sequence fuzzing through parseNdjson -> createTelemetryDecoder.
  let pState = createParserState();
  const decoder = createTelemetryDecoder();
  for (const step of input.protocolSteps) {
    const res = parseNdjson(pState, step.raw, step.maxBuffer);
    pState = res.state;
    if (res.frames.length === 0) {
      out.protocol.push({ tag: step.tag, kind: 'buffered', overflow: res.overflow });
      continue;
    }
    const frame = res.frames[res.frames.length - 1];
    if (frame === null) {
      if (step.invalidateOnNull) decoder.invalidate();
      out.protocol.push({
        tag: step.tag,
        kind: 'bad_line',
        overflow: res.overflow,
        badCount: res.bad.length,
      });
      continue;
    }
    const accepted = decoder.accept(frame);
    out.protocol.push({
      tag: step.tag,
      kind: accepted === null ? 'rejected' : 'accepted',
      stats: accepted,
    });
  }

  process.stdout.write(JSON.stringify(out));
});
"""


def _rand_point(rng: random.Random):
    pick = rng.randrange(5)
    if pick == 0:
        return None
    if pick == 1:
        return 0
    if pick == 2:
        return rng.randint(-50, 200)
    return round(rng.uniform(-100.0, 500.0), 3)


def _rand_series(rng: random.Random, min_keys: int = 0, max_keys: int = 5) -> dict:
    keys = rng.sample(VALID_IDS, rng.randint(min_keys, max_keys))
    return {k: [_rand_point(rng) for _ in range(rng.randint(0, 8))] for k in keys}


def _rand_snapshot(rng: random.Random, tick: int, series: dict | None = None) -> dict:
    snap = {
        "schema": 1,
        "label": rng.choice(("CPU °C", "GPU °C", "Fan RPM", "Temp 42°C")),
        "cpu": {"usage": round(rng.uniform(0.0, 100.0), 2), "note": "°C"},
        "meta": {"nested": {"zero": 0, "gap": None, "tick": tick}},
        "series": _rand_series(rng) if series is None else copy.deepcopy(series),
    }
    if rng.random() < 0.8:
        snap["ts"] = tick + round(rng.random(), 3)
    return snap


def _apply_delta_ref(current: dict, msg: dict) -> dict:
    out = copy.deepcopy(msg["data"])
    series = copy.deepcopy(current["series"])
    for sid, op in msg["series"].items():
        if "remove" in op:
            series.pop(sid, None)
        elif "replace" in op:
            series[sid] = list(op["replace"])
        else:
            series[sid] = series[sid][op["drop"] :] + list(op["append"])
    out["series"] = series
    return out


class NdjsonProtocolFuzzTests(unittest.TestCase):
    def test_python_encoder_seeded_round_trip_and_invalid_inputs(self):
        rng = random.Random(SEED)
        encoder = TelemetryEncoder("fuzz-py", snapshot_interval=5)
        histories: dict[str, list] = {"cpu_temp": [0, None], "gpu_temp": [42.5]}
        rebuilt = None
        expected_seq = 0

        for tick in range(250):
            # Mutate rolling windows to exercise append/drop, replace, add, and remove.
            op = rng.randrange(5)
            if op == 0:
                for vals in histories.values():
                    vals.append(_rand_point(rng))
                    if len(vals) > 6:
                        del vals[: rng.randint(1, 2)]
            elif op == 1 and histories:
                key = rng.choice(tuple(histories))
                histories[key] = [_rand_point(rng) for _ in range(rng.randint(0, 5))]
            elif op == 2:
                histories[rng.choice(VALID_IDS)] = [_rand_point(rng) for _ in range(rng.randint(0, 4))]
            elif op == 3 and len(histories) > 1:
                del histories[rng.choice(tuple(histories))]

            snap = _rand_snapshot(rng, tick, histories)
            msg = encoder.encode(snap)
            self.assertEqual(msg["schema"], 2)
            self.assertEqual(msg["stream"], "fuzz-py")
            self.assertEqual(msg["seq"], expected_seq)
            self.assertEqual(msg["type"], "snapshot" if expected_seq % 5 == 0 else "delta")
            rebuilt = copy.deepcopy(msg["data"]) if msg["type"] == "snapshot" else _apply_delta_ref(rebuilt, msg)
            self.assertEqual(rebuilt, snap)
            expected_seq += 1

            # Inject invalid snapshot every few ticks; seq must never advance.
            if tick % 4 == 0:
                bad = self._make_invalid_snapshot(rng, snap)
                with self.assertRaises(ValueError):
                    encoder.encode(bad)

        # Verify sequence stayed contiguous across all rejected snapshots.
        tail = encoder.encode(_rand_snapshot(rng, 250, histories))
        self.assertEqual(tail["seq"], expected_seq)

    @staticmethod
    def _make_invalid_snapshot(rng: random.Random, base: dict) -> object:
        bad = copy.deepcopy(base)
        kind = rng.randrange(9)
        if kind == 0:
            return rng.choice((None, [], "text", 42, True))
        if kind == 1:
            bad["schema"] = rng.choice((0, 2, "1", True, None))
        elif kind == 2:
            bad["series"][rng.choice(INVALID_IDS)] = [1]
        elif kind == 3:
            bad["series"]["cpu_temp"] = [rng.choice((float("nan"), float("inf"), float("-inf"), "x", True, {}))]
        elif kind == 4:
            bad["cpu"]["usage"] = rng.choice((float("nan"), float("inf"), float("-inf")))
        elif kind == 5:
            bad["ts"] = rng.choice((-1, float("nan"), float("inf"), "bad", None, True))
        elif kind == 6:
            bad["series"] = "not-a-dict"
        elif kind == 7:
            bad["series"]["cpu_temp"] = 123
        else:
            bad["meta"]["nested"]["bad"] = object()
        return bad

    @unittest.skipUnless(HAS_NODE, "node is required for JS NDJSON/protocol fuzz test")
    def test_node_parser_and_decoder_seeded_fuzz(self):
        rng = random.Random(SEED + 1)
        byte_chunks, byte_expectations = self._build_byte_fuzz_chunks(rng)
        protocol_steps, protocol_expectations = self._build_protocol_fuzz_steps(rng)

        payload = json.dumps(
            {"byteChunks": byte_chunks, "protocolSteps": protocol_steps},
            separators=(",", ":"),
        )
        proc = subprocess.run(
            ["node", "-e", NODE_DRIVER],
            input=payload,
            text=True,
            encoding="utf-8",
            capture_output=True,
            cwd=REPO,
            timeout=15,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"node failed: {proc.stderr}")
        result = json.loads(proc.stdout)

        # 1. Byte parser invariants and recovery.
        byte_rows = result["byteParser"]
        self.assertEqual(len(byte_rows), len(byte_chunks))
        for row, chunk in zip(byte_rows, byte_chunks):
            self.assertLessEqual(row["bufferLen"], chunk["maxBuffer"], row["tag"])
            if row["tag"] in byte_expectations["recover"]:
                self.assertEqual(row["msgCount"], 1, row["tag"])
                self.assertEqual(row["frames"][-1], byte_expectations["recover"][row["tag"]], row["tag"])
            if row["tag"] in byte_expectations["must_overflow"]:
                self.assertTrue(row["overflow"], row["tag"])
            if row["tag"] in byte_expectations["must_bad"]:
                self.assertGreaterEqual(row["badCount"], 1, row["tag"])

        # 2. Protocol round-trip, invalidation, ignore-without-invalidate, and recovery.
        proto_rows = result["protocol"]
        self.assertEqual(len(proto_rows), len(protocol_steps))
        for row in proto_rows:
            kind, expected = protocol_expectations[row["tag"]]
            if kind == "accepted":
                self.assertEqual(row["kind"], "accepted", row["tag"])
                self.assertEqual(row["stats"], expected, row["tag"])
            elif kind == "rejected":
                self.assertEqual(row["kind"], "rejected", row["tag"])
            elif kind == "bad_line":
                self.assertEqual(row["kind"], "bad_line", row["tag"])
            else:
                self.fail(f"unknown expectation kind: {kind}")

    @staticmethod
    def _build_byte_fuzz_chunks(rng: random.Random) -> tuple[list[dict], dict]:
        max_buf = 64
        chunks: list[dict] = []
        recover: dict[str, dict] = {}
        must_overflow: set[str] = set()
        must_bad: set[str] = set()

        def push(tag: str, raw: bytes, buf: int = max_buf):
            chunks.append({"tag": tag, "hex": raw.hex(), "maxBuffer": buf})

        # Split multibyte UTF-8 (°C = c2 b0 43) across 1-byte chunks.
        utf8_line = '{"t":"°C"}\n'.encode("utf-8")
        for i, b in enumerate(utf8_line):
            tag = f"utf8_byte_{i}"
            push(tag, bytes([b]))
            if i == len(utf8_line) - 1:
                recover[tag] = {"t": "°C"}

        # 180 deterministic fuzz cases: invalid UTF-8, oversized, truncated, non-object, deep JSON.
        for i in range(180):
            case = i % 6
            if case == 0:
                # Oversized line without newline, followed by tail + valid recovery line.
                push(f"ovf_head_{i}", b'{"x":"' + b"a" * 80)
                must_overflow.add(f"ovf_head_{i}")
                push(f"ovf_tail_{i}", b'tail"}\n{"ok":' + str(i).encode() + b"}\n")
                recover[f"ovf_tail_{i}"] = {"ok": i}
            elif case == 1:
                # Invalid UTF-8 bytes mixed with broken JSON, then clean recovery.
                junk = bytes([0xFF, 0xFE, 0xC3, 0x28]) + b"{bad\n"
                push(f"bad_utf8_{i}", junk)
                must_bad.add(f"bad_utf8_{i}")
                push(f"bad_utf8_rec_{i}", b'{"r":' + str(i).encode() + b"}\n")
                recover[f"bad_utf8_rec_{i}"] = {"r": i}
            elif case == 2:
                # Non-object JSON values.
                val = rng.choice((b"[1,2]", b"null", b"true", b"123", b'"str"'))
                push(f"nonobj_{i}", val + b"\n")
                must_bad.add(f"nonobj_{i}")
            elif case == 3:
                # Non-finite JSON tokens and truncated JSON.
                val = rng.choice((b'{"a":NaN}', b'{"a":Infinity}', b'{"a":-Infinity}', b'{"a":[1,'))
                push(f"trunc_{i}", val + b"\n")
                must_bad.add(f"trunc_{i}")
            elif case == 4:
                # Deeply nested JSON inside a larger buffer so it exercises JSON.parse, not overflow.
                depth = rng.randint(25, 220)
                deep = b'{"d":' * depth + b"1" + b"}" * depth + b"\n"
                push(f"deep_{i}", deep, buf=8192)
            else:
                # Random byte salad terminated by newline and valid recovery.
                salad = bytes(rng.randrange(256) for _ in range(rng.randint(1, 24))).replace(b"\n", b" ")
                push(f"rand_{i}", salad + b"\n")
                push(f"rand_rec_{i}", b'{"u":"' + "°C".encode("utf-8") + b'"}\n')
                recover[f"rand_rec_{i}"] = {"u": "°C"}

        return chunks, {
            "recover": recover,
            "must_overflow": must_overflow,
            "must_bad": must_bad,
        }

    @staticmethod
    def _build_protocol_fuzz_steps(rng: random.Random) -> tuple[list[dict], dict]:
        steps: list[dict] = []
        expectations: dict[str, tuple[str, object]] = {}
        max_buf = 1024 * 1024

        def add(tag: str, raw: str, kind: str, expected: object = None, invalidate_on_null: bool = True):
            steps.append(
                {
                    "tag": tag,
                    "raw": raw,
                    "maxBuffer": max_buf,
                    "invalidateOnNull": invalidate_on_null,
                }
            )
            expectations[tag] = (kind, expected)

        def add_obj(tag: str, obj: object, kind: str, expected: object = None):
            add(tag, json.dumps(obj, separators=(",", ":")) + "\n", kind, expected)

        # Valid schema-1 snapshots (incl. unicode, null gaps, 0, floats, nested dicts).
        for i in range(40):
            s1 = _rand_snapshot(rng, i)
            add_obj(f"s1_{i}", s1, "accepted", s1)

        # Valid schema-2 snapshot + delta sequences produced by Python TelemetryEncoder.
        enc = TelemetryEncoder("stream-a", snapshot_interval=10)
        histories = {"cpu_temp": [0, None, 55.5], "gpu_temp": [40]}
        rebuilt = None
        last_seq = -1
        for i in range(120):
            if i % 3 == 0:
                for vals in histories.values():
                    vals.append(_rand_point(rng))
                    if len(vals) > 5:
                        del vals[:1]
            elif i % 3 == 1:
                histories[rng.choice(VALID_IDS)] = [_rand_point(rng) for _ in range(rng.randint(0, 4))]
            elif len(histories) > 1:
                del histories[rng.choice(tuple(histories))]

            snap = _rand_snapshot(rng, i, histories)
            msg = enc.encode(snap)
            rebuilt = copy.deepcopy(msg["data"]) if msg["type"] == "snapshot" else _apply_delta_ref(rebuilt, msg)
            add_obj(f"s2_ok_{i}", msg, "accepted", rebuilt)
            last_seq = msg["seq"]

            # Periodically confirm unknown schema/type are ignored without invalidating sync.
            if i == 25:
                add_obj("unknown_schema_ignored", {"schema": 3, "x": 1}, "rejected")
            if i == 55:
                add_obj("unknown_type_ignored", {"schema": 2, "type": "ping"}, "rejected")

        # Corrupt/edge schema-2 frames followed by delta-must-fail and snapshot recovery.
        bad_cases = [
            (
                "seq_gap",
                {"schema": 2, "type": "delta", "stream": "stream-a", "seq": last_seq + 2,
                 "data": {"schema": 1}, "series": {}},
            ),
            (
                "wrong_stream",
                {"schema": 2, "type": "delta", "stream": "stream-other", "seq": last_seq + 1,
                 "data": {"schema": 1}, "series": {}},
            ),
            (
                "out_of_order_snapshot",
                {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": last_seq,
                 "data": {"schema": 1, "series": {"cpu_temp": [1]}}},
            ),
            (
                "delta_has_series_in_data",
                {"schema": 2, "type": "delta", "stream": "stream-a", "seq": last_seq + 1,
                 "data": {"schema": 1, "series": {}}, "series": {}},
            ),
            (
                "bad_drop_gt_len",
                {"schema": 2, "type": "delta", "stream": "stream-a", "seq": last_seq + 1,
                 "data": {"schema": 1}, "series": {"cpu_temp": {"drop": 999, "append": [1]}}},
            ),
            (
                "bad_remove_false",
                {"schema": 2, "type": "delta", "stream": "stream-a", "seq": last_seq + 1,
                 "data": {"schema": 1}, "series": {"cpu_temp": {"remove": False}}},
            ),
        ]
        for bad_id in INVALID_IDS:
            bad_cases.append(
                (
                    f"bad_id_{len(bad_id)}_{bad_id[:8]}",
                    {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": last_seq + 1,
                     "data": {"schema": 1, "series": {bad_id: [1]}}},
                )
            )
        for j, bad_pt in enumerate(("str", True, {}, [])):
            bad_cases.append(
                (
                    f"bad_point_{j}",
                    {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": last_seq + 1,
                     "data": {"schema": 1, "series": {"cpu_temp": [bad_pt]}}},
                )
            )

        rec_seq = last_seq + 1
        for idx, (label, bad_msg) in enumerate(bad_cases):
            # Re-sync before each fault so every fault independently proves invalidation + recovery.
            sync_snap = _rand_snapshot(rng, 1000 + idx, {"cpu_temp": [1, 2]})
            sync_msg = {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": rec_seq, "data": sync_snap}
            add_obj(f"sync_before_{label}", sync_msg, "accepted", sync_snap)

            # Adjust seq inside fault when testing relative to sync_msg.
            fault = copy.deepcopy(bad_msg)
            if label == "seq_gap":
                fault["seq"] = rec_seq + 2
            elif label in ("wrong_stream", "delta_has_series_in_data", "bad_drop_gt_len", "bad_remove_false"):
                fault["seq"] = rec_seq + 1
            elif label == "out_of_order_snapshot":
                fault["seq"] = rec_seq
            else:
                fault["seq"] = rec_seq + 1
            add_obj(f"fault_{label}", fault, "rejected")

            # After invalidation, even a contiguous delta must be rejected until a snapshot arrives.
            after_delta = {
                "schema": 2,
                "type": "delta",
                "stream": "stream-a",
                "seq": rec_seq + 1,
                "data": {"schema": 1},
                "series": {"cpu_temp": {"replace": [9]}},
            }
            add_obj(f"blocked_delta_{label}", after_delta, "rejected")

            rec_seq += 2
            rec_snap = _rand_snapshot(rng, 2000 + idx, {"cpu_temp": [idx, None, 0]})
            rec_msg = {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": rec_seq, "data": rec_snap}
            add_obj(f"recover_after_{label}", rec_msg, "accepted", rec_snap)
            rec_seq += 1

        # Raw malformed NDJSON lines (NaN, Infinity, truncated, array, null, primitive, unquoted byte).
        for k, raw in enumerate(
            (
                '{"schema":2,"type":"snapshot","stream":"stream-a","seq":9999,"data":{"schema":1,"series":{"cpu_temp":[NaN]}}}\n',
                '{"schema":2,"type":"snapshot","stream":"stream-a","seq":9999,"data":{"schema":1,"series":{"cpu_temp":[Infinity]}}}\n',
                '{"schema":2,"type":"delta"\n',
                "[1,2,3]\n",
                "null\n",
                '"hello"\n',
                '{"schema":1,"x":\xff}\n',
            )
        ):
            add(f"raw_bad_{k}", raw, "bad_line")
            blocked = {
                "schema": 2,
                "type": "delta",
                "stream": "stream-a",
                "seq": rec_seq,
                "data": {"schema": 1},
                "series": {},
            }
            add_obj(f"blocked_after_raw_bad_{k}", blocked, "rejected")
            rec_snap = _rand_snapshot(rng, 3000 + k, {"cpu_temp": [k]})
            rec_msg = {"schema": 2, "type": "snapshot", "stream": "stream-a", "seq": rec_seq, "data": rec_snap}
            add_obj(f"recover_after_raw_bad_{k}", rec_msg, "accepted", rec_snap)
            rec_seq += 1

        return steps, expectations


if __name__ == "__main__":
    unittest.main()
